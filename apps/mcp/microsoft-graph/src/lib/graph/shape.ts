import { marked } from 'marked';
import TurndownService from 'turndown';

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  // Teams emoji are empty elements (<emoji alt="🙂"></emoji>), which turndown treats as blank.
  blankReplacement: (_content, node) => {
    const el = node as unknown as {
      nodeName: string;
      getAttribute(name: string): string | null;
      isBlock?: boolean;
    };
    if (el.nodeName === 'EMOJI') return el.getAttribute('alt') ?? '';
    return el.isBlock ? '\n\n' : '';
  },
});
turndown.addRule('mention', {
  filter: (node) => node.nodeName === 'AT',
  replacement: (content) => `@${content}`,
});
turndown.addRule('image', {
  filter: 'img',
  replacement: (_content, node) => {
    const alt = (
      node as unknown as { getAttribute(name: string): string | null }
    ).getAttribute('alt');
    return alt ? `[image: ${alt}]` : '[image]';
  },
});

/** Teams message body -> Markdown. */
export function bodyToMarkdown(
  body?: { contentType?: string; content?: string } | null,
): string {
  const content = body?.content ?? '';
  if (!content) return '';
  if (body?.contentType !== 'html') return content.trim();
  // Inline emoji up front: as empty elements, turndown would swallow the whitespace around them.
  const html = content.replace(
    /<emoji\b[^>]*?\balt="([^"]*)"[^>]*>\s*<\/emoji>/gi,
    '$1',
  );
  return turndown.turndown(html).trim();
}

/** Markdown -> the HTML Teams expects. `<at>…</at>` tags pass through for mention resolution. */
export function markdownToHtml(markdown: string): string {
  return (
    marked.parse(markdown, { async: false, breaks: true, gfm: true }) as string
  ).trim();
}

/** `<at>…</at>` targets in composed HTML. Markdown autolinks emails, so inner tags are stripped. */
export function mentionTargets(html: string): { tag: string; ref: string }[] {
  return [...html.matchAll(/<at>([\s\S]*?)<\/at>/g)].map((m) => ({
    tag: m[0],
    ref: m[1]
      .replace(/<[^>]+>/g, '')
      .trim()
      .replace(/^@/, ''),
  }));
}

function who(identity: any): string | undefined {
  return (
    identity?.user?.displayName ??
    identity?.application?.displayName ??
    identity?.device?.displayName ??
    undefined
  );
}

function reactionCounts(reactions?: any[]): Record<string, number> | undefined {
  if (!reactions?.length) return undefined;
  const counts: Record<string, number> = {};
  for (const r of reactions)
    counts[r.reactionType] = (counts[r.reactionType] ?? 0) + 1;
  return counts;
}

function attachments(list?: any[]) {
  const files: { name?: string; url?: string }[] = [];
  const other: string[] = [];
  let quoted: { id?: string; from?: string; preview?: string } | undefined;
  for (const a of list ?? []) {
    if (a.contentType === 'reference')
      files.push({ name: a.name, url: a.contentUrl });
    else if (a.contentType === 'messageReference') {
      try {
        const ref = JSON.parse(a.content);
        quoted = {
          id: ref.messageId,
          from: ref.messageSender?.user?.displayName,
          preview: ref.messagePreview,
        };
      } catch {
        quoted = { id: a.id };
      }
    } else
      other.push(
        a.name ||
          String(a.contentType ?? 'attachment')
            .split('.')
            .pop()!,
      );
  }
  return { files, other, quoted };
}

/** Trim a Graph chatMessage down to what a reader needs. */
export function shapeMessage(m: any): Record<string, unknown> {
  if (m.messageType && m.messageType !== 'message') {
    const type = String(m.eventDetail?.['@odata.type'] ?? m.messageType)
      .split('.')
      .pop();
    return { id: m.id, at: m.createdDateTime, system: type };
  }
  const { files, other, quoted } = attachments(m.attachments);
  return {
    id: m.id,
    from: who(m.from),
    at: m.createdDateTime,
    edited: m.lastEditedDateTime ?? undefined,
    deleted: m.deletedDateTime ? true : undefined,
    subject: m.subject ?? undefined,
    importance:
      m.importance && m.importance !== 'normal' ? m.importance : undefined,
    replyToId: m.replyToId ?? undefined,
    inReplyTo: quoted,
    text: m.deletedDateTime ? undefined : bodyToMarkdown(m.body),
    files,
    cards: other,
    reactions: reactionCounts(m.reactions),
  };
}

export function byCreated(a: any, b: any): number {
  return String(a.createdDateTime).localeCompare(String(b.createdDateTime));
}

/** Display name for a chat: its topic, else the other members. */
export function chatLabel(chat: any, meId: string): string {
  if (chat.topic) return chat.topic;
  const others = (chat.members ?? [])
    .filter((m: any) => m.userId !== meId)
    .map((m: any) => m.displayName)
    .filter(Boolean);
  if (others.length) return others.join(', ');
  return chat.chatType === 'meeting' ? '(meeting chat)' : '(unnamed chat)';
}

export function isUnread(chat: any, meId: string): boolean {
  const last = chat.lastMessagePreview;
  if (!last?.createdDateTime || last.from?.user?.id === meId) return false;
  const read = chat.viewpoint?.lastMessageReadDateTime;
  return !read || new Date(last.createdDateTime) > new Date(read);
}

export function shapeChat(chat: any, meId: string) {
  const last = chat.lastMessagePreview;
  return {
    id: chat.id,
    name: chatLabel(chat, meId),
    type: chat.chatType,
    unread: isUnread(chat, meId) || undefined,
    last: last
      ? {
          from: who(last.from),
          at: last.createdDateTime,
          text: last.isDeleted
            ? '(deleted)'
            : bodyToMarkdown(last.body).slice(0, 280),
        }
      : undefined,
  };
}

/** WebVTT transcript -> "Speaker: text" lines, merging consecutive cues from one speaker. */
export function vttToText(vtt: string): string {
  const lines: string[] = [];
  let lastSpeaker: string | undefined;
  for (const match of vtt.matchAll(/<v ([^>]*)>([\s\S]*?)<\/v>/g)) {
    const speaker = match[1].trim();
    const text = match[2].replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (speaker === lastSpeaker) lines[lines.length - 1] += ` ${text}`;
    else lines.push(`${speaker}: ${text}`);
    lastSpeaker = speaker;
  }
  return lines.length ? lines.join('\n') : vtt;
}
