import { Injectable } from '@nestjs/common';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config';

export interface State {
  /** When `whats_new` last ran. */
  lastChecked?: string;
}

@Injectable()
export class StateService {
  private readonly file = join(config.dataDir, 'state.json');

  read(): State {
    try {
      return existsSync(this.file)
        ? JSON.parse(readFileSync(this.file, 'utf8'))
        : {};
    } catch {
      return {};
    }
  }

  write(patch: State): void {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      this.file,
      JSON.stringify({ ...this.read(), ...patch }, null, 2),
      { mode: 0o600 },
    );
  }
}
