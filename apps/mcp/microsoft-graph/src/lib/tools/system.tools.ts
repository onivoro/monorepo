import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { McpTool, McpToolRegistry } from '@onivoro/server-mcp';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { config } from '../config';
import { ADMIN_CONSENT, featureReport } from '../graph/features';
import { GraphService } from '../graph/graph.service';
import { out, RO } from '../util';

const authStatus = z.object({});

const login = z.object({
  method: z
    .enum(['browser', 'device_code'])
    .optional()
    .describe(
      'browser (default) opens the system browser; device_code returns a code to enter at microsoft.com/devicelogin',
    ),
  scopes: z
    .array(z.string())
    .optional()
    .describe(
      'Extra Graph scopes to request consent for, e.g. ["Chat.ReadWrite"]. Omit to use what is already consented.',
    ),
});

const graphRequest = z.object({
  method: z
    .enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE'])
    .optional()
    .describe('Default GET'),
  path: z
    .string()
    .describe(
      'Path under the API version, e.g. /me/chats or /teams/{id}/members',
    ),
  query: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe(
      'OData query options, e.g. {"$top": 5, "$select": "id,displayName"}',
    ),
  body: z.any().optional().describe('JSON request body'),
  beta: z
    .boolean()
    .optional()
    .describe('Use the /beta endpoint instead of /v1.0'),
});

const MAX_RAW_CHARS = 60_000;

/** Tools that stay available when GRAPH_READ_ONLY is set even though they are not read-only hinted. */
const KEEP_IN_READ_ONLY = new Set(['login', 'graph_request', 'download_file']);

@Injectable()
export class SystemTools implements OnApplicationBootstrap {
  constructor(
    private readonly auth: AuthService,
    private readonly graph: GraphService,
    private readonly registry: McpToolRegistry,
  ) {}

  onApplicationBootstrap() {
    if (!config.readOnly) return;
    for (const tool of this.registry.getTools()) {
      const { name, annotations } = tool.metadata;
      if (!annotations?.readOnlyHint && !KEEP_IN_READ_ONLY.has(name))
        this.registry.setToolEnabled(name, false);
    }
  }

  @McpTool({
    name: 'auth_status',
    description:
      'Show who is signed in to Microsoft Graph, which scopes were granted, and which capabilities those scopes do and do not unlock.',
    schema: authStatus,
    annotations: { readOnlyHint: true },
  })
  async authStatus() {
    try {
      const session = await this.auth.session();
      return out(describeSession(session));
    } catch (error) {
      return out({ signedIn: false, detail: (error as Error).message });
    }
  }

  @McpTool({
    name: 'login',
    description:
      'Sign in to Microsoft Graph on this machine. Needed once; the session is then cached in the OS keychain.',
    schema: login,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
  })
  async login(p: z.infer<typeof login>) {
    const scopes = p.scopes?.length ? p.scopes : undefined;
    if (p.method === 'device_code') {
      const { prompt, done } = await this.auth.loginDeviceCode(scopes);
      done.catch((error) =>
        console.error(
          `app-mcp-microsoft-graph: device-code sign-in failed: ${error.message}`,
        ),
      );
      return `${prompt}\n\nShow this to the user. Sign-in completes in the background; call auth_status afterwards to confirm.`;
    }
    return out(describeSession(await this.auth.loginInteractive(scopes)));
  }

  @McpTool({
    name: 'graph_request',
    description:
      "Escape hatch: call any Microsoft Graph endpoint with the signed-in user's token and get the raw JSON. " +
      'Prefer the dedicated tools; use this for things they do not cover.',
    schema: graphRequest,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    },
  })
  async graphRequest(p: z.infer<typeof graphRequest>) {
    const method = p.method ?? 'GET';
    if (config.readOnly && method !== 'GET')
      throw new Error(
        'The server is in read-only mode (GRAPH_READ_ONLY); only GET is allowed.',
      );
    if (/^https?:/i.test(p.path))
      throw new Error('Pass a path such as /me/chats, not a full URL.');
    const res = await this.graph.request(method, p.path, {
      query: p.query,
      body: p.body,
      beta: p.beta,
    });
    const text = res === undefined ? '(no content)' : JSON.stringify(res);
    return text.length > MAX_RAW_CHARS
      ? `${text.slice(0, MAX_RAW_CHARS)}\n…truncated (${text.length} chars). Narrow the request with $select / $top.`
      : text;
  }
}

export function describeSession(session: {
  name?: string;
  username: string;
  tenantId: string;
  scopes: string[];
}) {
  const report = featureReport(session.scopes);
  const missing = report.missingRecommendedScopes;
  return {
    signedIn: true,
    user: session.name
      ? `${session.name} <${session.username}>`
      : session.username,
    tenantId: session.tenantId,
    readOnlyMode: config.readOnly || undefined,
    grantedScopes: session.scopes,
    available: report.available,
    unavailable: report.unavailable,
    toUnlockEverything: missing.length
      ? {
          run: `app-mcp-microsoft-graph login --scopes ${missing.join(' ')}`,
          needsAdminConsent: missing.filter((s) => ADMIN_CONSENT.has(s)),
          note: 'If your tenant blocks user consent, the sign-in page offers to send an approval request to an admin.',
        }
      : undefined,
  };
}
