import { homedir } from 'node:os';
import { join } from 'node:path';

/** Client ID of Microsoft's first-party "Microsoft Graph Command Line Tools" public client. */
const GRAPH_CLI_TOOLS_CLIENT_ID = '14d82eec-204b-4c2f-b7e8-296a70dab67e';

export const config = {
  clientId: process.env.GRAPH_CLIENT_ID || GRAPH_CLI_TOOLS_CLIENT_ID,
  tenantId: process.env.GRAPH_TENANT_ID || 'organizations',
  /** `.default` returns exactly the scopes already consented, and never prompts for new ones. */
  scopes: splitScopes(process.env.GRAPH_SCOPES) ?? [
    'https://graph.microsoft.com/.default',
  ],
  account: process.env.GRAPH_ACCOUNT,
  readOnly: /^(1|true|yes)$/i.test(process.env.GRAPH_READ_ONLY ?? ''),
  dataDir:
    process.env.APP_MCP_MICROSOFT_GRAPH_HOME ||
    join(homedir(), '.app-mcp-microsoft-graph'),
};

export function splitScopes(value?: string): string[] | undefined {
  const scopes = (value ?? '').split(/[\s,]+/).filter(Boolean);
  return scopes.length ? scopes : undefined;
}
