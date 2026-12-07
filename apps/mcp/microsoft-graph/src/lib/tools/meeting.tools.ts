import { Injectable } from '@nestjs/common';
import { McpTool } from '@onivoro/server-mcp';
import { z } from 'zod';
import { GraphService } from '../graph/graph.service';
import { ResolverService } from '../graph/resolver.service';
import { markdownToHtml, vttToText } from '../graph/shape';
import { enc, mapLimit, out, RO, WRITE } from '../util';

const listMeetings = z.object({
  from: z.string().optional().describe('ISO start of the window (default now)'),
  to: z
    .string()
    .optional()
    .describe('ISO end of the window (default 7 days after from)'),
  onlineOnly: z
    .boolean()
    .optional()
    .describe('Only events that have a Teams meeting link'),
});

const createMeeting = z.object({
  subject: z.string().min(1),
  start: z.string().describe('Local start time, e.g. 2026-12-04T14:00'),
  end: z.string().describe('Local end time, e.g. 2026-12-04T14:30'),
  timeZone: z
    .string()
    .optional()
    .describe(
      "IANA or Windows time zone for start/end (default: this machine's zone)",
    ),
  attendees: z
    .array(z.string())
    .optional()
    .describe('Names or emails. They receive a calendar invitation by email.'),
  body: z.string().optional().describe('Agenda/description in Markdown'),
});

const getTranscript = z.object({
  joinUrl: z
    .string()
    .describe("The meeting's Teams join URL (from list_meetings)"),
  which: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'If a meeting has several transcripts, 1 = most recent (default)',
    ),
});

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

@Injectable()
export class MeetingTools {
  constructor(
    private readonly graph: GraphService,
    private readonly resolver: ResolverService,
  ) {}

  @McpTool({
    name: 'list_meetings',
    description:
      "List calendar events in a time window, with Teams join links. Times are in this machine's time zone.",
    schema: listMeetings,
    annotations: RO,
  })
  async listMeetings(p: z.infer<typeof listMeetings>) {
    const from = p.from ? new Date(p.from) : new Date();
    const to = p.to
      ? new Date(p.to)
      : new Date(from.getTime() + 7 * 24 * 3600_000);
    const timeZone = localZone();
    const events = await this.graph.paged(
      '/me/calendarView',
      {
        query: {
          startDateTime: from.toISOString(),
          endDateTime: to.toISOString(),
          $orderby: 'start/dateTime',
          $select:
            'id,subject,start,end,organizer,attendees,location,isOnlineMeeting,onlineMeeting,isCancelled,responseStatus',
          $top: 50,
        },
        headers: { Prefer: `outlook.timezone="${timeZone}"` },
        feature: 'read calendar',
      },
      200,
    );
    return out({
      timeZone,
      events: events
        .filter((e) => !p.onlineOnly || e.isOnlineMeeting)
        .map((e) => ({
          id: e.id,
          subject: e.subject,
          start: e.start?.dateTime?.slice(0, 16),
          end: e.end?.dateTime?.slice(0, 16),
          organizer: e.organizer?.emailAddress?.name,
          attendees: (e.attendees ?? []).map(
            (a: any) => a.emailAddress?.name ?? a.emailAddress?.address,
          ),
          location: e.location?.displayName,
          myResponse: e.responseStatus?.response,
          cancelled: e.isCancelled || undefined,
          joinUrl: e.onlineMeeting?.joinUrl,
        })),
    });
  }

  @McpTool({
    name: 'create_meeting',
    description:
      'Schedule a Teams meeting on your calendar. Attendees are emailed an invitation.',
    schema: createMeeting,
    annotations: WRITE,
  })
  async createMeeting(p: z.infer<typeof createMeeting>) {
    const timeZone = p.timeZone ?? localZone();
    const people = await mapLimit(p.attendees ?? [], 4, (ref) =>
      this.resolver.resolvePerson(ref),
    );
    const missing = people.filter((x) => !x.email).map((x) => x.displayName);
    if (missing.length)
      throw new Error(`No email address found for: ${missing.join(', ')}`);
    const event = await this.graph.request('POST', '/me/events', {
      body: {
        subject: p.subject,
        body: p.body
          ? { contentType: 'html', content: markdownToHtml(p.body) }
          : undefined,
        start: { dateTime: p.start, timeZone },
        end: { dateTime: p.end, timeZone },
        attendees: people.map((x) => ({
          type: 'required',
          emailAddress: { address: x.email, name: x.displayName },
        })),
        isOnlineMeeting: true,
        onlineMeetingProvider: 'teamsForBusiness',
      },
      feature: 'create meetings',
    });
    return out({
      created: true,
      id: event.id,
      subject: event.subject,
      start: event.start?.dateTime?.slice(0, 16),
      end: event.end?.dateTime?.slice(0, 16),
      timeZone,
      invited: people.map((x) => x.displayName),
      joinUrl: event.onlineMeeting?.joinUrl,
    });
  }

  @McpTool({
    name: 'get_transcript',
    description:
      'Get the transcript of a recorded/transcribed Teams meeting as "Speaker: text" lines.',
    schema: getTranscript,
    annotations: RO,
  })
  async getTranscript(p: z.infer<typeof getTranscript>) {
    const found = await this.graph.request('GET', '/me/onlineMeetings', {
      query: { $filter: `JoinWebUrl eq '${p.joinUrl.replace(/'/g, "''")}'` },
      feature: 'meeting transcripts',
    });
    const meeting = found.value?.[0];
    if (!meeting)
      throw new Error(
        'No online meeting found for that join URL (only meetings you organized or were invited to are visible).',
      );
    const base = `/me/onlineMeetings/${enc(meeting.id)}/transcripts`;
    const transcripts = (
      (
        await this.graph.request('GET', base, {
          feature: 'meeting transcripts',
        })
      ).value ?? []
    ).sort((a: any, b: any) =>
      String(b.createdDateTime).localeCompare(String(a.createdDateTime)),
    );
    if (!transcripts.length) throw new Error('That meeting has no transcript.');
    const chosen = transcripts[(p.which ?? 1) - 1];
    if (!chosen)
      throw new Error(
        `The meeting has only ${transcripts.length} transcript(s).`,
      );
    const vtt = await this.graph.request<string>(
      'GET',
      `${base}/${enc(chosen.id)}/content`,
      {
        query: { $format: 'text/vtt' },
        headers: { Accept: 'text/vtt' },
        responseType: 'text',
        feature: 'meeting transcripts',
      },
    );
    return `Meeting: ${meeting.subject ?? '(no subject)'}\nTranscript created: ${chosen.createdDateTime} (${transcripts.length} available)\n\n${vttToText(vtt)}`;
  }
}
