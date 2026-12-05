import { describe, expect, it } from 'vitest';
import { resolveInstall } from '../../src/config.js';

describe('install detection (Windows folders and WORDCRAFT_DIR)', () => {
  const win = (cli: string, env: NodeJS.ProcessEnv = { ProgramFiles: 'C:\\Program Files' }) => resolveInstall(env, (p) => p === cli, 'win32', 'C:\\Users\\u');
  it('finds wordcraft-cli in Program Files and in the ArtCraft Launcher folder', () => {
    expect(win('C:\\Program Files\\WordCraft\\wordcraft-cli.exe').cli).toBe('C:\\Program Files\\WordCraft\\wordcraft-cli.exe');
    expect(win('C:\\Program Files\\ArtCraft\\WordCraft\\wordcraft-cli.exe').cli).toBe('C:\\Program Files\\ArtCraft\\WordCraft\\wordcraft-cli.exe');
  });
  it('takes WORDCRAFT_DIR naming a folder called like the app', () => {
    const cli = 'D:\\Tools\\WordCraft\\wordcraft-cli.exe';
    expect(win(cli, { WORDCRAFT_DIR: 'D:\\Tools\\WordCraft' }).cli).toBe(cli);
  });
  it('still takes WORDCRAFT_DIR naming the executable itself', () => {
    const cli = 'D:\\Tools\\WordCraft\\wordcraft-cli.exe';
    expect(win(cli, { WORDCRAFT_DIR: cli }).cli).toBe(cli);
    const mac = resolveInstall({ WORDCRAFT_DIR: '/Applications/WordCraft.app' }, (p) => p === '/Applications/WordCraft.app/Contents/MacOS/wordcraft-cli', 'darwin', '/Users/u');
    expect(mac.cli).toBe('/Applications/WordCraft.app/Contents/MacOS/wordcraft-cli');
  });
});
