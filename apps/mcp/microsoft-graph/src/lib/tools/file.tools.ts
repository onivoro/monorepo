import { Injectable } from '@nestjs/common';
import { McpTool } from '@onivoro/server-mcp';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { GraphService } from '../graph/graph.service';
import {
  locationShape,
  ResolverService,
  type Location,
} from '../graph/resolver.service';
import { enc, out, RO, WRITE } from '../util';

const SIMPLE_UPLOAD_MAX = 4 * 1024 * 1024;
const CHUNK = 320 * 1024 * 32; // upload-session chunks must be multiples of 320 KiB

const sendFile = z.object({
  ...locationShape,
  path: z.string().describe('Absolute path of the local file to send'),
  text: z
    .string()
    .optional()
    .describe('Message to send with the file, in Markdown'),
  parentMessageId: z
    .string()
    .optional()
    .describe(
      'Channel only: reply in this thread instead of starting a new one',
    ),
});

const listChannelFiles = z.object({
  team: z.string().describe('Team name or ID'),
  channel: z.string().describe('Channel name or ID'),
  folder: z
    .string()
    .optional()
    .describe("Sub-folder path inside the channel's Files tab"),
});

const downloadFile = z.object({
  url: z
    .string()
    .optional()
    .describe(
      'A file URL from a message attachment or a SharePoint/OneDrive link',
    ),
  driveId: z
    .string()
    .optional()
    .describe('Use with itemId, as returned by list_channel_files'),
  itemId: z.string().optional(),
  saveTo: z
    .string()
    .optional()
    .describe(
      'Destination file or directory (default ~/Downloads). Existing files are never overwritten.',
    ),
});

@Injectable()
export class FileTools {
  constructor(
    private readonly graph: GraphService,
    private readonly resolver: ResolverService,
  ) {}

  @McpTool({
    name: 'send_file',
    description:
      'Upload a local file and post it as an attachment in a chat or channel. ' +
      'Chat files go to your OneDrive "Microsoft Teams Chat Files" folder and are shared with the chat members; channel files go to the channel\'s Files tab.',
    schema: sendFile,
    annotations: WRITE,
  })
  async sendFile(p: z.infer<typeof sendFile>) {
    const loc = await this.resolver.resolveLocation(p, true);
    const name = basename(p.path);
    const size = (await stat(p.path)).size;

    let parent: string;
    if (loc.kind === 'chat') {
      parent = `/me/drive/root:/${enc('Microsoft Teams Chat Files')}/${enc(name)}:`;
    } else {
      const folder = await this.graph.request(
        'GET',
        `${loc.base}/filesFolder`,
        { feature: 'read and download files' },
      );
      parent = `/drives/${enc(folder.parentReference.driveId)}/items/${enc(folder.id)}:/${enc(name)}:`;
    }
    const uploaded = await this.upload(parent, p.path, size);
    const item = await this.graph.request(
      'GET',
      `/drives/${enc(uploaded.parentReference.driveId)}/items/${enc(uploaded.id)}`,
      {
        query: { $select: 'id,name,webUrl,webDavUrl,eTag' },
        feature: 'send files',
      },
    );
    const guid =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(
        item.eTag ?? '',
      )?.[0];
    if (!guid)
      throw new Error(
        `Uploaded ${item.name} (${item.webUrl}) but could not derive an attachment ID from it.`,
      );

    const warning =
      loc.kind === 'chat' ? await this.shareWithChat(loc, uploaded) : undefined;

    const composed = await this.resolver.compose(p.text || item.name);
    composed.body.content = `${p.text ? composed.body.content : ''}<attachment id="${guid}"></attachment>`;
    if (p.parentMessageId && loc.kind === 'chat')
      throw new Error('parentMessageId only applies to channels.');
    const path = p.parentMessageId
      ? `${loc.base}/messages/${enc(p.parentMessageId)}/replies`
      : `${loc.base}/messages`;
    const sent = await this.graph.request('POST', path, {
      body: {
        body: composed.body,
        mentions: p.text ? composed.mentions : undefined,
        attachments: [
          {
            id: guid,
            contentType: 'reference',
            contentUrl: item.webDavUrl ?? item.webUrl,
            name: item.name,
          },
        ],
      },
      feature:
        loc.kind === 'chat' ? 'send chat messages' : 'post channel messages',
    });
    return out({
      sent: true,
      messageId: sent.id,
      file: item.name,
      bytes: size,
      url: item.webUrl,
      warning,
    });
  }

  @McpTool({
    name: 'list_channel_files',
    description: "List files in a channel's Files tab.",
    schema: listChannelFiles,
    annotations: RO,
  })
  async listChannelFiles(p: z.infer<typeof listChannelFiles>) {
    const loc = await this.resolver.resolveLocation(p);
    const folder = await this.graph.request('GET', `${loc.base}/filesFolder`, {
      feature: 'read and download files',
    });
    const driveId = folder.parentReference.driveId;
    const sub = p.folder
      ? `:/${p.folder.split('/').filter(Boolean).map(enc).join('/')}:`
      : '';
    const items = await this.graph.paged(
      `/drives/${enc(driveId)}/items/${enc(folder.id)}${sub}/children`,
      {
        query: {
          $select:
            'id,name,size,folder,lastModifiedDateTime,lastModifiedBy,webUrl',
          $top: 200,
        },
        feature: 'read and download files',
      },
      500,
    );
    return out({
      driveId,
      items: items.map((i) => ({
        itemId: i.id,
        name: i.name,
        folder: i.folder ? true : undefined,
        bytes: i.folder ? undefined : i.size,
        modified: i.lastModifiedDateTime,
        by: i.lastModifiedBy?.user?.displayName,
        url: i.webUrl,
      })),
    });
  }

  @McpTool({
    name: 'download_file',
    description:
      'Download a file shared in Teams (message attachment URL, SharePoint/OneDrive link, or driveId + itemId) to the local disk.',
    schema: downloadFile,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
  })
  async downloadFile(p: z.infer<typeof downloadFile>) {
    let item: any;
    if (p.driveId && p.itemId) {
      item = await this.graph.request(
        'GET',
        `/drives/${enc(p.driveId)}/items/${enc(p.itemId)}`,
        { feature: 'read and download files' },
      );
    } else if (p.url) {
      const token = `u!${Buffer.from(p.url).toString('base64url')}`;
      item = await this.graph.request('GET', `/shares/${token}/driveItem`, {
        feature: 'read and download files',
      });
    } else {
      throw new Error('Pass url, or driveId and itemId.');
    }
    if (item.folder) throw new Error(`${item.name} is a folder, not a file.`);
    const downloadUrl = item['@microsoft.graph.downloadUrl'];
    if (!downloadUrl)
      throw new Error(`Graph returned no download URL for ${item.name}.`);

    const destination = freePath(p.saveTo, item.name);
    mkdirSync(dirname(destination), { recursive: true });
    // Pre-authenticated, short-lived URL: fetched without the bearer token.
    const res = await fetch(downloadUrl);
    if (!res.ok || !res.body)
      throw new Error(`Download failed: HTTP ${res.status}`);
    await pipeline(
      Readable.fromWeb(res.body as any),
      createWriteStream(destination, { flags: 'wx' }),
    );
    return out({ saved: destination, bytes: item.size });
  }

  private async upload(
    parent: string,
    filePath: string,
    size: number,
  ): Promise<any> {
    if (size <= SIMPLE_UPLOAD_MAX) {
      return this.graph.request('PUT', `${parent}/content`, {
        query: { '@microsoft.graph.conflictBehavior': 'rename' },
        rawBody: await readFile(filePath),
        feature: 'send files',
      });
    }
    const session = await this.graph.request(
      'POST',
      `${parent}/createUploadSession`,
      {
        body: { item: { '@microsoft.graph.conflictBehavior': 'rename' } },
        feature: 'send files',
      },
    );
    const handle = await open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(CHUNK);
      for (let offset = 0; offset < size; ) {
        const { bytesRead } = await handle.read(buffer, 0, CHUNK, offset);
        // The session URL is pre-authenticated and not on graph.microsoft.com: no bearer token.
        const res = await fetch(session.uploadUrl, {
          method: 'PUT',
          headers: {
            'Content-Length': String(bytesRead),
            'Content-Range': `bytes ${offset}-${offset + bytesRead - 1}/${size}`,
          },
          body: buffer.subarray(0, bytesRead),
        });
        if (!res.ok)
          throw new Error(
            `Upload failed at byte ${offset}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`,
          );
        offset += bytesRead;
        if (offset >= size) return res.json();
      }
      throw new Error('Upload ended without a completed item.');
    } finally {
      await handle.close();
    }
  }

  /** The Teams client grants chat members access when it attaches a file; over Graph we must do it. */
  private async shareWithChat(
    loc: Extract<Location, { kind: 'chat' }>,
    item: any,
  ): Promise<string | undefined> {
    try {
      const me = await this.graph.me();
      const members =
        (
          await this.graph.request('GET', `${loc.base}/members`, {
            feature: 'read chats',
          })
        ).value ?? [];
      const recipients = members
        .filter((m: any) => m.userId !== me.id && m.email)
        .map((m: any) => ({ email: m.email }));
      if (!recipients.length) return undefined;
      await this.graph.request(
        'POST',
        `/drives/${enc(item.parentReference.driveId)}/items/${enc(item.id)}/invite`,
        {
          body: {
            requireSignIn: true,
            sendInvitation: false,
            roles: ['read'],
            recipients,
          },
          feature: 'send files',
        },
      );
      return undefined;
    } catch (error) {
      return `File sent, but granting the chat members access failed (${(error as Error).message}). They may need to request access.`;
    }
  }
}

function freePath(saveTo: string | undefined, name: string): string {
  const safeName = basename(name);
  let target = saveTo
    ? resolve(saveTo.replace(/^~(?=\/|$)/, homedir()))
    : join(homedir(), 'Downloads');
  if (
    !saveTo ||
    saveTo.endsWith('/') ||
    (existsSync(target) && !extname(target))
  )
    target = join(target, safeName);
  const ext = extname(target);
  const stem = target.slice(0, target.length - ext.length);
  for (let n = 1; existsSync(target); n++) target = `${stem} (${n})${ext}`;
  return target;
}
