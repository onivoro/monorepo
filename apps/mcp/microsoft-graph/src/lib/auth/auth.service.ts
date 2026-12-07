import { Injectable } from '@nestjs/common';
import {
  InteractionRequiredAuthError,
  PublicClientApplication,
  type AccountInfo,
  type AuthenticationResult,
  type ICachePlugin,
} from '@azure/msal-node';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { config } from '../config';

export class NotSignedInError extends Error {
  constructor(detail = 'Not signed in to Microsoft Graph.') {
    super(
      `${detail} Call the "login" tool, or run \`app-mcp-microsoft-graph login\` in a terminal.`,
    );
  }
}

export interface Session {
  id: string;
  tenantId: string;
  name?: string;
  username: string;
  scopes: string[];
}

const LOGIN_TIMEOUT_MS = 5 * 60_000;

@Injectable()
export class AuthService {
  private pcaPromise?: Promise<PublicClientApplication>;
  private cached?: AuthenticationResult;

  private pca(): Promise<PublicClientApplication> {
    return (this.pcaPromise ??= this.createClient());
  }

  private async createClient(): Promise<PublicClientApplication> {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    return new PublicClientApplication({
      auth: {
        clientId: config.clientId,
        authority: `https://login.microsoftonline.com/${config.tenantId}`,
      },
      cache: { cachePlugin: await createCachePlugin() },
      // stdout is the MCP protocol channel: MSAL must never log there.
      system: {
        loggerOptions: {
          loggerCallback: () => undefined,
          piiLoggingEnabled: false,
        },
      },
    });
  }

  private async account(): Promise<AccountInfo | undefined> {
    const accounts = await (await this.pca()).getTokenCache().getAllAccounts();
    if (config.account) {
      return accounts.find(
        (a) => a.username.toLowerCase() === config.account!.toLowerCase(),
      );
    }
    return accounts[0];
  }

  private async result(force = false): Promise<AuthenticationResult> {
    if (
      !force &&
      this.cached?.expiresOn &&
      this.cached.expiresOn.getTime() - Date.now() > 120_000
    ) {
      return this.cached;
    }
    const account = await this.account();
    if (!account) throw new NotSignedInError();
    try {
      this.cached = await (
        await this.pca()
      ).acquireTokenSilent({
        account,
        scopes: config.scopes,
        forceRefresh: force,
      });
      return this.cached;
    } catch (error) {
      this.cached = undefined;
      if (error instanceof InteractionRequiredAuthError) {
        throw new NotSignedInError(
          'The Microsoft Graph session expired or needs re-consent.',
        );
      }
      throw error;
    }
  }

  async getToken(force = false): Promise<string> {
    return (await this.result(force)).accessToken;
  }

  async session(): Promise<Session> {
    return toSession(await this.result());
  }

  /** Sign in through the system browser (auth code + PKCE on a localhost redirect). */
  async loginInteractive(scopes = config.scopes): Promise<Session> {
    const pca = await this.pca();
    const login = pca.acquireTokenInteractive({
      scopes,
      prompt: 'select_account',
      openBrowser: async (url) => {
        console.error(
          `Opening the browser to sign in. If nothing opens, visit:\n${url}`,
        );
        openUrl(url);
      },
      successTemplate:
        '<h3>Signed in to app-mcp-microsoft-graph. You can close this tab.</h3>',
      errorTemplate: '<h3>Sign-in failed.</h3><p>{{error}}</p>',
    });
    this.cached = await withTimeout(
      login,
      LOGIN_TIMEOUT_MS,
      'Timed out waiting for the browser sign-in.',
    );
    return toSession(this.cached);
  }

  /**
   * Device-code sign-in. Resolves `prompt` as soon as the code is known; `done` settles
   * when the user finishes (or the code expires).
   */
  async loginDeviceCode(
    scopes = config.scopes,
  ): Promise<{ prompt: string; done: Promise<Session> }> {
    const pca = await this.pca();
    let showPrompt!: (message: string) => void;
    const prompt = new Promise<string>((resolve) => (showPrompt = resolve));
    const done = pca
      .acquireTokenByDeviceCode({
        scopes,
        deviceCodeCallback: (r) => showPrompt(r.message),
      })
      .then((result) => {
        if (!result) throw new Error('Device-code sign-in returned no token.');
        this.cached = result;
        return toSession(result);
      });
    // If the flow fails before a code is issued, surface that instead of hanging.
    const failed = done.then(
      () => new Promise<string>(() => undefined),
      (error) => Promise.reject(error),
    );
    return { prompt: await Promise.race([prompt, failed]), done };
  }

  async logout(): Promise<number> {
    const cache = (await this.pca()).getTokenCache();
    const accounts = await cache.getAllAccounts();
    for (const account of accounts) await cache.removeAccount(account);
    this.cached = undefined;
    return accounts.length;
  }
}

function toSession(result: AuthenticationResult): Session {
  const account = result.account!;
  return {
    id: account.localAccountId,
    tenantId: account.tenantId,
    name: account.name,
    username: account.username,
    scopes: result.scopes
      .map((s) => s.replace(/^https:\/\/graph\.microsoft\.com\//i, ''))
      .filter(
        (s) => !/^(openid|profile|offline_access|email|\.default)$/i.test(s),
      ),
  };
}

function openUrl(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true })
    .on('error', () => undefined)
    .unref();
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>(
    (_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)),
  );
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Token cache in the OS keychain (macOS Keychain / DPAPI / libsecret); 0600 file as a fallback. */
async function createCachePlugin(): Promise<ICachePlugin> {
  const cachePath = join(config.dataDir, 'msal-cache.json');
  try {
    const { DataProtectionScope, PersistenceCachePlugin, PersistenceCreator } =
      await import('@azure/msal-node-extensions');
    const persistence = await PersistenceCreator.createPersistence({
      cachePath,
      dataProtectionScope: DataProtectionScope.CurrentUser,
      serviceName: 'app-mcp-microsoft-graph',
      accountName: 'msal-token-cache',
      usePlaintextFileOnLinux: false,
    });
    return new PersistenceCachePlugin(persistence);
  } catch (error) {
    console.error(
      `app-mcp-microsoft-graph: OS keychain unavailable (${(error as Error).message}); ` +
        `storing the token cache in ${cachePath} with owner-only permissions.`,
    );
    return {
      async beforeCacheAccess(context) {
        if (existsSync(cachePath))
          context.tokenCache.deserialize(readFileSync(cachePath, 'utf8'));
      },
      async afterCacheAccess(context) {
        if (!context.cacheHasChanged) return;
        writeFileSync(cachePath, context.tokenCache.serialize(), {
          mode: 0o600,
        });
        chmodSync(cachePath, 0o600);
      },
    };
  }
}
