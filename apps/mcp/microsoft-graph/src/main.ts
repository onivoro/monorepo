#!/usr/bin/env node
import 'reflect-metadata';
import type { LoggerService } from '@nestjs/common';
import { AuthService } from './lib/auth/auth.service';
import { config, splitScopes } from './lib/config';
import { GraphService } from './lib/graph/graph.service';
import { describeSession } from './lib/tools/system.tools';

/** stdout carries the MCP protocol, so Nest may only ever log to stderr. */
class StderrLogger implements LoggerService {
  log() {}
  debug() {}
  verbose() {}
  warn(message: unknown, ...rest: unknown[]) {
    console.error('[warn]', message, ...rest);
  }
  error(message: unknown, ...rest: unknown[]) {
    console.error('[error]', message, ...rest);
  }
}

const HELP = `app-mcp-microsoft-graph — Microsoft Teams over Microsoft Graph, as a stdio MCP server

  app-mcp-microsoft-graph                serve MCP on stdio (what an MCP client runs)
  app-mcp-microsoft-graph login [--device-code] [--scopes "Chat.ReadWrite ..."]
  app-mcp-microsoft-graph status         who is signed in, granted scopes, live probes
  app-mcp-microsoft-graph logout

Environment: GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_SCOPES, GRAPH_ACCOUNT, GRAPH_READ_ONLY=1, APP_MCP_MICROSOFT_GRAPH_HOME`;

async function serve() {
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('./lib/app.module');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: new StderrLogger(),
  });
  const shutdown = () => void app.close().finally(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('close', shutdown);
}

async function login(args: string[]) {
  const auth = new AuthService();
  const at = args.indexOf('--scopes');
  const scopes =
    at >= 0
      ? splitScopes(
          args
            .slice(at + 1)
            .filter((a) => !a.startsWith('--'))
            .join(' '),
        )
      : undefined;
  let session;
  if (args.includes('--device-code')) {
    const { prompt, done } = await auth.loginDeviceCode(scopes);
    console.log(prompt);
    session = await done;
  } else {
    session = await auth.loginInteractive(scopes);
  }
  console.log(JSON.stringify(describeSession(session), null, 2));
}

async function status() {
  const auth = new AuthService();
  const graph = new GraphService(auth);
  console.log(JSON.stringify(describeSession(await auth.session()), null, 2));
  const probes: [string, string][] = [
    ['profile', '/me?$select=displayName'],
    ['chats', '/me/chats?$top=1'],
    ['teams', '/me/joinedTeams?$select=id'],
    ['presence', '/me/presence'],
    ['calendar', '/me/events?$top=1&$select=id'],
  ];
  console.log('\nLive probes:');
  for (const [name, path] of probes) {
    const result = await graph.request('GET', path).then(
      () => 'ok',
      (error) => String(error.message).split(' | ')[0],
    );
    console.log(`  ${name.padEnd(9)} ${result}`);
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case 'serve':
      return serve();
    case 'login':
      return login(args);
    case 'status':
      return status();
    case 'logout':
      return console.log(
        `Removed ${await new AuthService().logout()} cached account(s) from ${config.dataDir}.`,
      );
    default:
      console.log(HELP);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
