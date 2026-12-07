import { Injectable } from '@nestjs/common';
import { McpTool } from '@onivoro/server-mcp';
import { z } from 'zod';
import { GraphService } from '../graph/graph.service';
import { ResolverService } from '../graph/resolver.service';
import { byCreated, isUnread, shapeChat, shapeMessage } from '../graph/shape';
import { StateService } from '../state.service';
import { enc, mapLimit, out, RO, WRITE } from '../util';

const listChats = z.object({
  unreadOnly: z
    .boolean()
    .optional()
    .describe('Only chats with unread messages'),
  limit: z.number().int().min(1).max(50).optional().describe('Default 25'),
});

const getChatMessages = z.object({
  chat: z
    .string()
    .describe(
      "Chat ID (19:…), group chat topic, or a person's name for a 1:1 chat",
    ),
  limit: z.number().int().min(1).max(200).optional().describe('Default 30'),
  before: z
    .string()
    .optional()
    .describe(
      'ISO timestamp: only messages created before this (for paging back)',
    ),
  since: z
    .string()
    .optional()
    .describe('ISO timestamp: only messages created or edited after this'),
});

const sendChatMessage = z.object({
  chat: z
    .string()
    .describe(
      "Chat ID, group chat topic, or a person's name/email (starts a 1:1 chat if none exists)",
    ),
  text: z
    .string()
    .min(1)
    .describe(
      'Message in Markdown. Mention someone with <at>their name or email</at>.',
    ),
  importance: z.enum(['normal', 'high', 'urgent']).optional(),
});

const createChat = z.object({
  people: z
    .array(z.string())
    .min(1)
    .describe('Names, emails or user IDs of the other participants'),
  topic: z
    .string()
    .optional()
    .describe('Group chat title (ignored for 1:1 chats)'),
});

const markChatRead = z.object({
  chat: z.string().describe('Chat ID, topic, or person name'),
});

const whatsNew = z.object({
  since: z
    .string()
    .optional()
    .describe(
      'ISO timestamp. Defaults to the last time this tool ran (or 24h ago).',
    ),
  includeChannels: z
    .boolean()
    .optional()
    .describe('Also scan team channels for new posts (default true)'),
  teams: z
    .array(z.string())
    .optional()
    .describe('Limit the channel scan to these team names'),
  advance: z
    .boolean()
    .optional()
    .describe('Remember "now" as the next starting point (default true)'),
});

const MAX_CHANNELS = 60;

@Injectable()
export class ChatTools {
  constructor(
    private readonly graph: GraphService,
    private readonly resolver: ResolverService,
    private readonly state: StateService,
  ) {}

  @McpTool({
    name: 'list_chats',
    description:
      'List the most recently active Teams chats (1:1, group, meeting) with unread flag and last-message preview.',
    schema: listChats,
    annotations: RO,
  })
  async listChats(p: z.infer<typeof listChats>) {
    const me = await this.graph.me();
    let chats = await this.resolver.recentChats(true);
    if (p.unreadOnly) chats = chats.filter((c) => isUnread(c, me.id));
    return out(chats.slice(0, p.limit ?? 25).map((c) => shapeChat(c, me.id)));
  }

  @McpTool({
    name: 'get_chat_messages',
    description:
      'Read messages from a Teams chat, oldest first. Page back with `before` set to the oldest timestamp returned.',
    schema: getChatMessages,
    annotations: RO,
  })
  async getChatMessages(p: z.infer<typeof getChatMessages>) {
    const chatId = await this.resolver.resolveChat(p.chat);
    const limit = p.limit ?? 30;
    // Graph only allows filtering on the property being sorted by.
    const query = p.since
      ? {
          $orderby: 'lastModifiedDateTime desc',
          $filter: `lastModifiedDateTime gt ${iso(p.since)}`,
        }
      : {
          $orderby: 'createdDateTime desc',
          $filter: p.before ? `createdDateTime lt ${iso(p.before)}` : undefined,
        };
    const messages = await this.graph.paged(
      `/chats/${enc(chatId)}/messages`,
      { query: { ...query, $top: Math.min(limit, 50) }, feature: 'read chats' },
      limit,
    );
    return out({
      chatId,
      messages: messages.sort(byCreated).map(shapeMessage),
    });
  }

  @McpTool({
    name: 'send_chat_message',
    description:
      'Send a message in a Teams chat as the signed-in user. Visible to the other participants immediately.',
    schema: sendChatMessage,
    annotations: WRITE,
  })
  async sendChatMessage(p: z.infer<typeof sendChatMessage>) {
    const chatId = await this.resolver.resolveChat(p.chat, true);
    const { body, mentions } = await this.resolver.compose(p.text);
    const sent = await this.graph.request(
      'POST',
      `/chats/${enc(chatId)}/messages`,
      {
        body: { body, mentions, importance: p.importance },
        feature: 'send chat messages',
      },
    );
    return out({
      sent: true,
      chatId,
      messageId: sent.id,
      at: sent.createdDateTime,
    });
  }

  @McpTool({
    name: 'create_chat',
    description:
      'Start a 1:1 or group chat. For 1:1, returns the existing chat if there is one.',
    schema: createChat,
    annotations: WRITE,
  })
  async createChat(p: z.infer<typeof createChat>) {
    const people = await mapLimit(p.people, 4, (ref) =>
      this.resolver.resolvePerson(ref),
    );
    const chat = await this.resolver.createChat(people, p.topic);
    return out({
      chatId: chat.id,
      type: chat.chatType,
      topic: chat.topic,
      with: people.map((x) => x.displayName),
    });
  }

  @McpTool({
    name: 'mark_chat_read',
    description: 'Mark a chat as read for the signed-in user.',
    schema: markChatRead,
    annotations: { ...WRITE, idempotentHint: true },
  })
  async markChatRead(p: z.infer<typeof markChatRead>) {
    const chatId = await this.resolver.resolveChat(p.chat);
    const me = await this.graph.me();
    await this.graph.request(
      'POST',
      `/chats/${enc(chatId)}/markChatReadForUser`,
      {
        body: { user: { id: me.id, tenantId: me.tenantId } },
        feature: 'read chats',
      },
    );
    return out({ markedRead: true, chatId });
  }

  @McpTool({
    name: 'whats_new',
    description:
      'Inbox check: unread chats plus channel posts and replies from other people since the last check. ' +
      'Graph has no push over stdio, so call this to poll.',
    schema: whatsNew,
    annotations: RO,
  })
  async whatsNew(p: z.infer<typeof whatsNew>) {
    const me = await this.graph.me();
    const since = iso(
      p.since ??
        this.state.read().lastChecked ??
        new Date(Date.now() - 24 * 3600_000).toISOString(),
    );
    const now = new Date().toISOString();
    const result: Record<string, unknown> = { since, checkedAt: now };

    try {
      const chats = await this.resolver.recentChats(true);
      result.chats = chats
        .filter((c) => {
          const last = c.lastMessagePreview;
          const fromOther = last && last.from?.user?.id !== me.id;
          return (
            isUnread(c, me.id) || (fromOther && last.createdDateTime > since)
          );
        })
        .map((c) => shapeChat(c, me.id));
    } catch (error) {
      result.chatsError = (error as Error).message;
    }

    if (p.includeChannels !== false) {
      try {
        Object.assign(
          result,
          await this.newChannelPosts(since, me.id, p.teams),
        );
      } catch (error) {
        result.channelsError = (error as Error).message;
      }
    }

    if (p.advance !== false) this.state.write({ lastChecked: now });
    return out(result);
  }

  private async newChannelPosts(
    since: string,
    meId: string,
    teamFilter?: string[],
  ) {
    let teams = (await this.resolver.joinedTeams()).filter(
      (t) => !t.isArchived,
    );
    if (teamFilter?.length) {
      const wanted = teamFilter.map((t) => t.toLowerCase());
      teams = teams.filter((t) =>
        wanted.some(
          (w) => t.displayName.toLowerCase().includes(w) || t.id === w,
        ),
      );
    }
    const perTeam = await mapLimit(teams, 4, async (team) =>
      (await this.resolver.teamChannels(team.id)).map((channel) => ({
        team,
        channel,
      })),
    );
    const all = perTeam.flat();
    const targets = all.slice(0, MAX_CHANNELS);

    const scan = async ({ team, channel }: (typeof targets)[number]) => {
      const changed = await this.graph.paged(
        `/teams/${enc(team.id)}/channels/${enc(channel.id)}/messages/delta`,
        {
          query: { $filter: `lastModifiedDateTime gt ${since}` },
          feature: 'read channel messages',
        },
        50,
      );
      const messages = changed
        .filter(
          (m) =>
            m.messageType === 'message' &&
            !m.deletedDateTime &&
            m.from?.user?.id !== meId,
        )
        .sort(byCreated)
        .map(shapeMessage);
      return messages.length
        ? { team: team.displayName, channel: channel.displayName, messages }
        : undefined;
    };

    if (!targets.length) return { channels: [] };
    // Probe one channel first so a missing scope fails once instead of once per channel.
    const first = await scan(targets[0]);
    const rest = await mapLimit(targets.slice(1), 5, (t) =>
      scan(t).catch(() => undefined),
    );
    return {
      channels: [first, ...rest].filter(Boolean),
      channelsNote:
        all.length > MAX_CHANNELS
          ? `Scanned ${MAX_CHANNELS} of ${all.length} channels; pass teams to narrow.`
          : undefined,
    };
  }
}

function iso(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime()))
    throw new Error(`Not a valid timestamp: ${value}`);
  return date.toISOString();
}
