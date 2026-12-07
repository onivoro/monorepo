import { Injectable } from '@nestjs/common';
import { McpTool } from '@onivoro/server-mcp';
import { z } from 'zod';
import { GraphService } from '../graph/graph.service';
import {
  locationShape,
  messagePath,
  ResolverService,
} from '../graph/resolver.service';
import { enc, out, DESTRUCTIVE, RO, WRITE } from '../util';

const target = {
  ...locationShape,
  messageId: z.string().describe('ID of the message'),
  parentMessageId: z
    .string()
    .optional()
    .describe(
      "For a reply inside a channel thread: the ID of the thread's root post",
    ),
};

const editMessage = z.object({
  ...target,
  text: z.string().min(1).describe('Replacement text in Markdown'),
});
const deleteMessage = z.object(target);
const react = z.object({
  ...target,
  reaction: z
    .string()
    .describe(
      'An emoji (👍 ❤️ 😆 😮 😢 😠 …) or one of: like, heart, laugh, surprised, sad, angry',
    ),
  remove: z
    .boolean()
    .optional()
    .describe('Remove the reaction instead of adding it'),
});
const searchMessages = z.object({
  query: z
    .string()
    .min(1)
    .describe(
      'Keywords; supports KQL such as from:name, sent>=2026-11-01, IsMentioned:true',
    ),
  limit: z.number().int().min(1).max(25).optional().describe('Default 15'),
});

const REACTIONS: Record<string, string> = {
  like: '👍',
  heart: '❤️',
  laugh: '😆',
  surprised: '😮',
  sad: '😢',
  angry: '😠',
};

@Injectable()
export class MessageTools {
  constructor(
    private readonly graph: GraphService,
    private readonly resolver: ResolverService,
  ) {}

  @McpTool({
    name: 'edit_message',
    description:
      'Edit a message the signed-in user sent, in a chat or a channel.',
    schema: editMessage,
    annotations: { ...DESTRUCTIVE, idempotentHint: true },
  })
  async editMessage(p: z.infer<typeof editMessage>) {
    const loc = await this.resolver.resolveLocation(p);
    const { body, mentions } = await this.resolver.compose(p.text);
    await this.graph.request(
      'PATCH',
      messagePath(loc, p.messageId, p.parentMessageId),
      {
        body: { body, mentions },
        feature:
          loc.kind === 'chat'
            ? 'send chat messages'
            : 'edit or delete channel messages',
      },
    );
    return out({ edited: true, messageId: p.messageId });
  }

  @McpTool({
    name: 'delete_message',
    description:
      'Delete (soft-delete) a message the signed-in user sent, in a chat or a channel.',
    schema: deleteMessage,
    annotations: { ...DESTRUCTIVE, idempotentHint: true },
  })
  async deleteMessage(p: z.infer<typeof deleteMessage>) {
    const loc = await this.resolver.resolveLocation(p);
    let path = messagePath(loc, p.messageId, p.parentMessageId);
    // Chat soft-delete is only exposed under the user, not under /chats.
    if (loc.kind === 'chat')
      path = `/users/${enc((await this.graph.me()).id)}${path}`;
    await this.graph.request('POST', `${path}/softDelete`, {
      feature:
        loc.kind === 'chat'
          ? 'send chat messages'
          : 'edit or delete channel messages',
    });
    return out({ deleted: true, messageId: p.messageId });
  }

  @McpTool({
    name: 'react',
    description:
      'Add or remove an emoji reaction on a chat or channel message.',
    schema: react,
    annotations: { ...WRITE, idempotentHint: true },
  })
  async react(p: z.infer<typeof react>) {
    const loc = await this.resolver.resolveLocation(p);
    const reactionType = REACTIONS[p.reaction.toLowerCase()] ?? p.reaction;
    await this.graph.request(
      'POST',
      `${messagePath(loc, p.messageId, p.parentMessageId)}/${p.remove ? 'unsetReaction' : 'setReaction'}`,
      {
        body: { reactionType },
        feature:
          loc.kind === 'chat' ? 'send chat messages' : 'post channel messages',
      },
    );
    return out({
      [p.remove ? 'removed' : 'added']: reactionType,
      messageId: p.messageId,
    });
  }

  @McpTool({
    name: 'search_messages',
    description:
      'Full-text search across Teams chat and channel messages the signed-in user can see.',
    schema: searchMessages,
    annotations: RO,
  })
  async searchMessages(p: z.infer<typeof searchMessages>) {
    const res = await this.graph.request('POST', '/search/query', {
      body: {
        requests: [
          {
            entityTypes: ['chatMessage'],
            query: { queryString: p.query },
            from: 0,
            size: p.limit ?? 15,
          },
        ],
      },
      feature: 'search messages',
    });
    const container = res.value?.[0]?.hitsContainers?.[0];
    const hits = (container?.hits ?? []).map((hit: any) => {
      const r = hit.resource ?? {};
      return {
        messageId: r.id,
        from: r.from?.emailAddress?.name ?? r.from?.user?.displayName,
        at: r.createdDateTime,
        chatId: r.chatId,
        teamId: r.channelIdentity?.teamId,
        channelId: r.channelIdentity?.channelId,
        subject: r.subject,
        summary: String(hit.summary ?? '')
          .replace(/<\/?c\d+>/g, '')
          .replace(/<ddd\/>/g, '…'),
        url: r.webLink ?? r.webUrl,
      };
    });
    return out({ total: container?.total, hits });
  }
}
