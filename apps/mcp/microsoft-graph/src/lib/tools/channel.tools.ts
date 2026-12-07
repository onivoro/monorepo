import { Injectable } from '@nestjs/common';
import { McpTool } from '@onivoro/server-mcp';
import { z } from 'zod';
import { GraphService } from '../graph/graph.service';
import { ResolverService } from '../graph/resolver.service';
import { byCreated, shapeMessage } from '../graph/shape';
import { enc, out, RO, WRITE } from '../util';

const team = z.string().describe('Team name or ID');
const channel = z.string().describe('Channel name or ID');
const text = z
  .string()
  .min(1)
  .describe(
    'Message in Markdown. Mention someone with <at>their name or email</at>.',
  );

const listTeams = z.object({});
const listChannels = z.object({ team });
const getChannelMessages = z.object({
  team,
  channel,
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe('Number of most recent threads (default 15)'),
  repliesPerThread: z
    .number()
    .int()
    .min(0)
    .max(50)
    .optional()
    .describe('Latest replies shown per thread (default 3)'),
});
const getThread = z.object({
  team,
  channel,
  messageId: z.string().describe("ID of the thread's root post"),
});
const postChannelMessage = z.object({
  team,
  channel,
  text,
  subject: z.string().optional().describe('Optional post title'),
  importance: z.enum(['normal', 'high', 'urgent']).optional(),
});
const replyToThread = z.object({
  team,
  channel,
  messageId: z.string().describe("ID of the thread's root post"),
  text,
});

@Injectable()
export class ChannelTools {
  constructor(
    private readonly graph: GraphService,
    private readonly resolver: ResolverService,
  ) {}

  @McpTool({
    name: 'list_teams',
    description: 'List the Teams the signed-in user belongs to.',
    schema: listTeams,
    annotations: RO,
  })
  async listTeams() {
    const teams = await this.resolver.joinedTeams();
    return out(
      teams.map((t) => ({
        id: t.id,
        name: t.displayName,
        description: t.description,
        archived: t.isArchived || undefined,
      })),
    );
  }

  @McpTool({
    name: 'list_channels',
    description: 'List the channels of a team.',
    schema: listChannels,
    annotations: RO,
  })
  async listChannels(p: z.infer<typeof listChannels>) {
    const teamId = await this.resolver.resolveTeam(p.team);
    const channels = await this.resolver.teamChannels(teamId);
    return out({
      teamId,
      channels: channels.map((c) => ({
        id: c.id,
        name: c.displayName,
        description: c.description,
        type: c.membershipType,
      })),
    });
  }

  @McpTool({
    name: 'get_channel_messages',
    description:
      'Read the most recent threads in a channel, each with its reply count and latest replies. Use get_thread for a full thread.',
    schema: getChannelMessages,
    annotations: RO,
  })
  async getChannelMessages(p: z.infer<typeof getChannelMessages>) {
    const loc = await this.resolver.resolveLocation(p);
    const keep = p.repliesPerThread ?? 3;
    const res = await this.graph.request('GET', `${loc.base}/messages`, {
      query: { $top: p.limit ?? 15, $expand: 'replies' },
      feature: 'read channel messages',
    });
    const threads = (res.value ?? []).sort(byCreated).map((m: any) => {
      const replies = (m.replies ?? [])
        .filter((r: any) => !r.deletedDateTime)
        .sort(byCreated);
      return {
        ...shapeMessage(m),
        replyCount: replies.length || undefined,
        latestReplies: keep
          ? replies.slice(-keep).map(shapeMessage)
          : undefined,
      };
    });
    return out({ ...ids(loc), threads });
  }

  @McpTool({
    name: 'get_thread',
    description:
      'Read a channel thread: the root post and all its replies, oldest first.',
    schema: getThread,
    annotations: RO,
  })
  async getThread(p: z.infer<typeof getThread>) {
    const loc = await this.resolver.resolveLocation(p);
    const path = `${loc.base}/messages/${enc(p.messageId)}`;
    const [root, replies] = await Promise.all([
      this.graph.request('GET', path, { feature: 'read channel messages' }),
      this.graph.paged(
        `${path}/replies`,
        { query: { $top: 50 }, feature: 'read channel messages' },
        500,
      ),
    ]);
    return out({
      ...ids(loc),
      post: shapeMessage(root),
      replies: replies.sort(byCreated).map(shapeMessage),
    });
  }

  @McpTool({
    name: 'post_channel_message',
    description:
      'Start a new thread in a team channel as the signed-in user. Visible to the whole channel.',
    schema: postChannelMessage,
    annotations: WRITE,
  })
  async postChannelMessage(p: z.infer<typeof postChannelMessage>) {
    const loc = await this.resolver.resolveLocation(p);
    const { body, mentions } = await this.resolver.compose(p.text);
    const sent = await this.graph.request('POST', `${loc.base}/messages`, {
      body: { subject: p.subject, body, mentions, importance: p.importance },
      feature: 'post channel messages',
    });
    return out({
      sent: true,
      ...ids(loc),
      messageId: sent.id,
      at: sent.createdDateTime,
      url: sent.webUrl,
    });
  }

  @McpTool({
    name: 'reply_to_thread',
    description: 'Reply in an existing channel thread as the signed-in user.',
    schema: replyToThread,
    annotations: WRITE,
  })
  async replyToThread(p: z.infer<typeof replyToThread>) {
    const loc = await this.resolver.resolveLocation(p);
    const { body, mentions } = await this.resolver.compose(p.text);
    const sent = await this.graph.request(
      'POST',
      `${loc.base}/messages/${enc(p.messageId)}/replies`,
      {
        body: { body, mentions },
        feature: 'post channel messages',
      },
    );
    return out({
      sent: true,
      ...ids(loc),
      parentMessageId: p.messageId,
      messageId: sent.id,
      at: sent.createdDateTime,
    });
  }
}

function ids(loc: { kind: string; teamId?: string; channelId?: string }) {
  return { teamId: loc.teamId, channelId: loc.channelId };
}
