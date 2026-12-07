import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { enc, mapLimit } from '../util';
import { GraphError, GraphService } from './graph.service';
import { chatLabel, markdownToHtml, mentionTargets } from './shape';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TTL_MS = 60_000;

/** A user ID or an email address: looked up directly, not searched by display name. */
const isDirectRef = (query: string) => GUID.test(query) || query.includes('@');

export interface Person {
  id: string;
  displayName: string;
  email?: string;
}

export type Location =
  | { kind: 'chat'; chatId: string; base: string }
  | { kind: 'channel'; teamId: string; channelId: string; base: string };

/** Shared tool parameters for "where": a chat, or a team + channel. */
export const locationShape = {
  chat: z
    .string()
    .optional()
    .describe(
      "Chat ID (19:…), group chat topic, or a person's name/email for a 1:1 chat. Use this OR team + channel.",
    ),
  team: z
    .string()
    .optional()
    .describe('Team name or ID (use together with channel)'),
  channel: z
    .string()
    .optional()
    .describe('Channel name or ID (use together with team)'),
};

interface Cached<T> {
  at: number;
  value: T;
}

@Injectable()
export class ResolverService {
  private chats?: Cached<any[]>;
  private teams?: Cached<any[]>;
  private readonly channels = new Map<string, Cached<any[]>>();

  constructor(private readonly graph: GraphService) {}

  // ---- people ----

  async findPeople(query: string, limit = 8): Promise<Person[]> {
    const select = 'id,displayName,mail,userPrincipalName';
    const toPerson = (u: any): Person => ({
      id: u.id,
      displayName: u.displayName,
      email: u.mail ?? u.userPrincipalName,
    });
    if (isDirectRef(query)) {
      try {
        const user = await this.graph.request('GET', `/users/${enc(query)}`, {
          query: { $select: select },
          feature: 'find people',
        });
        return [toPerson(user)];
      } catch (error) {
        if (
          GUID.test(query) ||
          !(error instanceof GraphError) ||
          error.status !== 404
        )
          throw error;
        // /users/{key} only takes the sign-in name; the address may be a mail address that differs from it.
        const res = await this.graph.request('GET', '/users', {
          query: {
            $filter: `mail eq '${query.replace(/'/g, "''")}'`,
            $select: select,
            $top: limit,
          },
          feature: 'find people',
        });
        return (res.value ?? []).map(toPerson);
      }
    }
    try {
      const res = await this.graph.request('GET', '/users', {
        query: {
          $search: `"displayName:${query.replace(/"/g, '')}"`,
          $select: select,
          $top: limit,
        },
        headers: { ConsistencyLevel: 'eventual' },
        feature: 'find people',
      });
      return (res.value ?? []).map(toPerson);
    } catch (error) {
      if (!(error instanceof GraphError) || error.status !== 403) throw error;
      // No directory scope: fall back to the people the user works with (People.Read).
      const res = await this.graph.request('GET', '/me/people', {
        query: { $search: `"${query.replace(/"/g, '')}"`, $top: limit },
        feature: 'find people',
      });
      return (res.value ?? [])
        .filter((p: any) => p.personType?.subclass === 'OrganizationUser')
        .map((p: any) => ({
          id: p.id,
          displayName: p.displayName,
          email: p.scoredEmailAddresses?.[0]?.address ?? p.userPrincipalName,
        }));
    }
  }

  async resolvePerson(query: string): Promise<Person> {
    const people = await this.findPeople(query);
    // An ID or email was looked up directly: there is no display name to match the query against.
    if (isDirectRef(query)) {
      if (people.length === 1) return people[0];
      if (!people.length) throw new Error(`No person matches "${query}".`);
    }
    return pickOne(
      people,
      query,
      'person',
      (p) => p.displayName,
      (p) => `${p.displayName} <${p.email ?? p.id}>`,
    );
  }

  // ---- chats ----

  /** The 50 most recently active chats, with members and last-message preview. */
  async recentChats(fresh = false): Promise<any[]> {
    if (!fresh && this.chats && Date.now() - this.chats.at < TTL_MS)
      return this.chats.value;
    const query = {
      $orderby: 'lastMessagePreview/createdDateTime desc',
      $top: 50,
    };
    let chats: any[];
    try {
      chats =
        (
          await this.graph.request('GET', '/me/chats', {
            query: { ...query, $expand: 'members,lastMessagePreview' },
            feature: 'read chats',
          })
        ).value ?? [];
    } catch (error) {
      if (!(error instanceof GraphError) || error.status !== 400) throw error;
      // Some tenants reject the double $expand: fetch previews, then members for untitled chats.
      chats =
        (
          await this.graph.request('GET', '/me/chats', {
            query: { ...query, $expand: 'lastMessagePreview' },
            feature: 'read chats',
          })
        ).value ?? [];
      await mapLimit(
        chats.filter((c) => !c.topic),
        5,
        async (chat) => {
          chat.members = (
            await this.graph
              .request('GET', `/chats/${enc(chat.id)}/members`)
              .catch(() => ({ value: [] }))
          ).value;
        },
      );
    }
    this.chats = { at: Date.now(), value: chats };
    return chats;
  }

  /** Resolve a chat reference. With `create`, a person with no existing 1:1 chat gets one. */
  async resolveChat(ref: string, create = false): Promise<string> {
    if (/^19:/.test(ref)) return ref;
    const me = await this.graph.me();
    const chats = await this.recentChats();
    const label = (c: any) => chatLabel(c, me.id);
    const needle = ref.toLowerCase();
    let matches = chats.filter((c) => label(c).toLowerCase() === needle);
    if (!matches.length)
      matches = chats.filter((c) => label(c).toLowerCase().includes(needle));
    const oneOnOne = matches.filter((c) => c.chatType === 'oneOnOne');
    if (oneOnOne.length === 1) return oneOnOne[0].id;
    if (matches.length === 1) return matches[0].id;
    if (matches.length > 1) {
      throw new Error(
        `"${ref}" matches several chats; pass a chat ID instead:\n` +
          matches
            .slice(0, 10)
            .map((c) => `- ${label(c)} [${c.chatType}] ${c.id}`)
            .join('\n'),
      );
    }
    if (!create) {
      throw new Error(
        `No recent chat matches "${ref}". Use list_chats to find its ID, or create_chat to start one.`,
      );
    }
    const person = await this.resolvePerson(ref);
    return (await this.createChat([person])).id;
  }

  /** Creates a chat with the given people (plus the signed-in user). 1:1 chats are returned if they already exist. */
  async createChat(people: Person[], topic?: string): Promise<any> {
    const me = await this.graph.me();
    const member = (id: string) => ({
      '@odata.type': '#microsoft.graph.aadUserConversationMember',
      roles: ['owner'],
      'user@odata.bind': `https://graph.microsoft.com/v1.0/users('${id}')`,
    });
    const others = people.filter((p) => p.id !== me.id);
    const chat = await this.graph.request('POST', '/chats', {
      body: {
        chatType: others.length === 1 ? 'oneOnOne' : 'group',
        ...(topic && others.length > 1 ? { topic } : {}),
        members: [member(me.id), ...others.map((p) => member(p.id))],
      },
      feature: 'create chats',
    });
    this.chats = undefined;
    return chat;
  }

  // ---- teams and channels ----

  async joinedTeams(): Promise<any[]> {
    if (this.teams && Date.now() - this.teams.at < 5 * TTL_MS)
      return this.teams.value;
    const teams = await this.graph.paged(
      '/me/joinedTeams',
      {
        query: { $select: 'id,displayName,description,isArchived' },
        feature: 'list teams',
      },
      500,
    );
    this.teams = { at: Date.now(), value: teams };
    return teams;
  }

  async teamChannels(teamId: string): Promise<any[]> {
    const cached = this.channels.get(teamId);
    if (cached && Date.now() - cached.at < 5 * TTL_MS) return cached.value;
    const channels = await this.graph.paged(
      `/teams/${enc(teamId)}/channels`,
      {
        query: { $select: 'id,displayName,description,membershipType' },
        feature: 'list channels',
      },
      500,
    );
    this.channels.set(teamId, { at: Date.now(), value: channels });
    return channels;
  }

  async resolveTeam(ref: string): Promise<string> {
    if (GUID.test(ref)) return ref;
    const team = pickOne(
      await this.joinedTeams(),
      ref,
      'team',
      (t) => t.displayName,
      (t) => `${t.displayName} ${t.id}`,
    );
    return team.id;
  }

  async resolveChannel(teamId: string, ref: string): Promise<string> {
    if (/^19:/.test(ref)) return ref;
    const channel = pickOne(
      await this.teamChannels(teamId),
      ref,
      'channel',
      (c) => c.displayName,
      (c) => `${c.displayName} ${c.id}`,
    );
    return channel.id;
  }

  async resolveLocation(
    p: { chat?: string; team?: string; channel?: string },
    createChat = false,
  ): Promise<Location> {
    if (p.chat && (p.team || p.channel))
      throw new Error('Pass either chat, or team + channel, not both.');
    if (p.chat) {
      const chatId = await this.resolveChat(p.chat, createChat);
      return { kind: 'chat', chatId, base: `/chats/${enc(chatId)}` };
    }
    if (p.team && p.channel) {
      const teamId = await this.resolveTeam(p.team);
      const channelId = await this.resolveChannel(teamId, p.channel);
      return {
        kind: 'channel',
        teamId,
        channelId,
        base: `/teams/${enc(teamId)}/channels/${enc(channelId)}`,
      };
    }
    throw new Error('Say where: pass chat, or both team and channel.');
  }

  // ---- composing ----

  /**
   * Markdown -> a Graph message body. `<at>name or email</at>` becomes a real @mention.
   */
  async compose(markdown: string): Promise<{
    body: { contentType: 'html'; content: string };
    mentions?: any[];
  }> {
    let html = markdownToHtml(markdown);
    const targets = mentionTargets(html);
    if (!targets.length)
      return { body: { contentType: 'html', content: html } };
    const mentions: any[] = [];
    for (const [index, target] of targets.entries()) {
      const person = await this.resolvePerson(target.ref);
      html = html.replace(
        target.tag,
        () => `<at id="${index}">${escapeHtml(person.displayName)}</at>`,
      );
      mentions.push({
        id: index,
        mentionText: person.displayName,
        mentioned: {
          user: {
            id: person.id,
            displayName: person.displayName,
            userIdentityType: 'aadUser',
          },
        },
      });
    }
    return { body: { contentType: 'html', content: html }, mentions };
  }
}

export function messagePath(
  loc: Location,
  messageId: string,
  parentMessageId?: string,
): string {
  if (parentMessageId && loc.kind === 'chat')
    throw new Error('parentMessageId only applies to channel thread replies.');
  return parentMessageId
    ? `${loc.base}/messages/${enc(parentMessageId)}/replies/${enc(messageId)}`
    : `${loc.base}/messages/${enc(messageId)}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Exact (case-insensitive) match wins; otherwise a unique substring match; otherwise explain. */
export function pickOne<T>(
  items: T[],
  ref: string,
  kind: string,
  name: (item: T) => string,
  describe: (item: T) => string,
): T {
  const needle = ref.toLowerCase();
  const exact = items.filter((i) => name(i)?.toLowerCase() === needle);
  if (exact.length === 1) return exact[0];
  const partial = exact.length
    ? exact
    : items.filter((i) => name(i)?.toLowerCase().includes(needle));
  if (partial.length === 1) return partial[0];
  if (!partial.length) throw new Error(`No ${kind} matches "${ref}".`);
  throw new Error(
    `"${ref}" matches several ${kind}s; be more specific or pass an ID:\n${partial
      .slice(0, 10)
      .map((i) => `- ${describe(i)}`)
      .join('\n')}`,
  );
}
