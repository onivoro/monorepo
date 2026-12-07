import { Injectable } from '@nestjs/common';
import { McpTool } from '@onivoro/server-mcp';
import { z } from 'zod';
import { GraphService } from '../graph/graph.service';
import { ResolverService } from '../graph/resolver.service';
import { enc, mapLimit, out, RO, WRITE } from '../util';

const findPeople = z.object({
  query: z.string().min(1).describe('Name, email address or user ID'),
  limit: z.number().int().min(1).max(25).optional(),
});

const getPresence = z.object({
  people: z
    .array(z.string())
    .max(25)
    .optional()
    .describe('Names, emails or user IDs. Omit for your own presence.'),
});

const setStatus = z.object({
  availability: z
    .enum([
      'Available',
      'Busy',
      'DoNotDisturb',
      'BeRightBack',
      'Away',
      'Offline',
      'Reset',
    ])
    .optional()
    .describe('Presence to show. Reset returns to automatic presence.'),
  message: z
    .string()
    .optional()
    .describe('Status message text. An empty string clears it.'),
  expiresInMinutes: z
    .number()
    .int()
    .min(5)
    .max(10080)
    .optional()
    .describe(
      'How long the availability and message last (default 60 for availability; no expiry for the message)',
    ),
});

@Injectable()
export class PeopleTools {
  constructor(
    private readonly graph: GraphService,
    private readonly resolver: ResolverService,
  ) {}

  @McpTool({
    name: 'find_people',
    description: 'Look up people in the organization by name or email.',
    schema: findPeople,
    annotations: RO,
  })
  async findPeople(p: z.infer<typeof findPeople>) {
    return out(await this.resolver.findPeople(p.query, p.limit ?? 8));
  }

  @McpTool({
    name: 'get_presence',
    description:
      'Get Teams presence (availability, activity, status message) for yourself or other people.',
    schema: getPresence,
    annotations: RO,
  })
  async getPresence(p: z.infer<typeof getPresence>) {
    const shape = (x: any, name?: string) => ({
      name,
      availability: x.availability,
      activity: x.activity !== x.availability ? x.activity : undefined,
      statusMessage: x.statusMessage?.message?.content || undefined,
    });
    if (!p.people?.length) {
      const me = await this.graph.me();
      return out(
        shape(
          await this.graph.request('GET', '/me/presence', {
            feature: 'read presence',
          }),
          me.name ?? me.username,
        ),
      );
    }
    const people = await mapLimit(p.people, 4, (ref) =>
      this.resolver.resolvePerson(ref),
    );
    const res = await this.graph.request(
      'POST',
      '/communications/getPresencesByUserId',
      {
        body: { ids: people.map((x) => x.id) },
        feature: 'read presence',
      },
    );
    const names = new Map(people.map((x) => [x.id, x.displayName]));
    return out((res.value ?? []).map((x: any) => shape(x, names.get(x.id))));
  }

  @McpTool({
    name: 'set_status',
    description: 'Set your own Teams availability and/or status message.',
    schema: setStatus,
    annotations: { ...WRITE, idempotentHint: true },
  })
  async setStatus(p: z.infer<typeof setStatus>) {
    if (p.availability === undefined && p.message === undefined)
      throw new Error('Pass availability, message, or both.');
    const base = `/users/${enc((await this.graph.me()).id)}/presence`;
    const done: Record<string, unknown> = {};

    if (p.availability === 'Reset') {
      await this.graph.request('POST', `${base}/clearUserPreferredPresence`, {
        body: {},
        feature: 'set presence',
      });
      done.availability = 'automatic';
    } else if (p.availability) {
      await this.graph.request('POST', `${base}/setUserPreferredPresence`, {
        body: {
          availability: p.availability,
          activity: p.availability === 'Offline' ? 'OffWork' : p.availability,
          expirationDuration: `PT${p.expiresInMinutes ?? 60}M`,
        },
        feature: 'set presence',
      });
      done.availability = p.availability;
    }

    if (p.message !== undefined) {
      const expiry = p.expiresInMinutes
        ? {
            dateTime: new Date(Date.now() + p.expiresInMinutes * 60_000)
              .toISOString()
              .replace('Z', ''),
            timeZone: 'UTC',
          }
        : undefined;
      await this.graph.request('POST', `${base}/setStatusMessage`, {
        body: {
          statusMessage: {
            message: { content: p.message, contentType: 'text' },
            expiryDateTime: expiry,
          },
        },
        feature: 'set presence',
      });
      done.message = p.message || '(cleared)';
    }
    return out({ set: done });
  }
}
