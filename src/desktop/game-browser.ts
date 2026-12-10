import { randomUUID } from 'node:crypto'
import { BrowserWindow, session } from 'electron'
import { gameBrowserRequest } from '../shared/world-work.js'
import type { GameChecks, GameProbe } from '../shared/world-work.js'

export class GameBrowser {
  private readonly active = new Map<string, BrowserWindow>()

  private create(id: string, show: boolean) {
    const isolated = session.fromPartition('merocosm-game-' + randomUUID(), { cache: false })
    const window = new BrowserWindow({
      width: 1020, height: 780, show: false, title: 'Merocosm · Game',
      webPreferences: {
        session: isolated, sandbox: true, contextIsolation: true,
        nodeIntegration: false, webSecurity: true, devTools: false, backgroundThrottling: false,
      },
    })
    isolated.webRequest.onBeforeRequest((details, reply) => reply({ cancel: !details.url.startsWith('data:') }))
    isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.on('will-download', event => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', event => event.preventDefault())
    window.webContents.on('will-frame-navigate', event => event.preventDefault())
    window.webContents.on('will-redirect', event => event.preventDefault())
    window.on('page-title-updated', event => event.preventDefault())
    this.active.set(id, window)
    window.once('closed', () => {
      this.active.delete(id)
      isolated.webRequest.onBeforeRequest(null)
      void isolated.clearStorageData().catch(() => undefined)
    })
    if (show) window.once('ready-to-show', () => window.show())
    return window
  }

  private load(window: BrowserWindow, html: string) {
    return window.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'))
  }

  async play(html: string) {
    const window = this.create(randomUUID(), true)
    try { await this.load(window, html) }
    catch (cause) { if (!window.isDestroyed()) window.destroy(); throw cause }
  }

  private async check(window: BrowserWindow, probe: GameProbe): Promise<GameChecks> {
    await this.load(window, probe.html)
    const source = `(() => {
      const checks = [];
      const outcome = () => document.querySelector('#status')?.dataset.outcome;
      const board = () => document.querySelector('#game');
      const signature = () => board()?.innerHTML;
      const validButton = button => button instanceof HTMLButtonElement && !button.disabled && button.getClientRects().length > 0;
      const started = outcome() === 'playing' && !!board()?.getClientRects().length &&
        [...document.querySelectorAll('#game button[data-move]')].some(validButton);
      checks.push({ name: 'Visible playable board', passed: started, detail: 'The rendered game opens with an available move.' });
      const initial = signature();
      const play = (moves, expected) => {
        let changed = 0;
        for (const move of moves) {
          if (outcome() !== 'playing') return { passed: false, detail: 'The game ended before the final supplied move.' };
          const button = [...document.querySelectorAll('#game button[data-move]')].find(item => item.dataset.move === move);
          if (!validButton(button)) return { passed: false, detail: 'A supplied move was unavailable: ' + move };
          const before = signature();
          button.click();
          if (signature() !== before) ++changed;
        }
        return { passed: outcome() === expected && changed >= Math.min(moves.length, 2),
          detail: 'Performed ' + moves.length + ' moves; ' + changed + ' changed the board; outcome = ' + (outcome() ?? 'missing') };
      };
      const reset = () => {
        const button = document.querySelector('#restart');
        if (!validButton(button)) return false;
        button.click();
        return outcome() === 'playing' && signature() === initial;
      };
      if (started) {
        checks.push({ name: 'Play to a win', ...play(${JSON.stringify(probe.win)}, 'won') });
        const restart = reset();
        checks.push({ name: 'Restart restores the initial board', passed: restart, detail: 'The restart control resets the visible board and status.' });
        if (restart) checks.push({ name: 'Play to a loss', ...play(${JSON.stringify(probe.lose)}, 'lost') });
      }
      return checks;
    })()`
    return window.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: source }])
  }

  receive(value: unknown, send: (value: { type: 'world-game-result'; id: string; checks?: GameChecks; error?: string }) => void) {
    if (value && typeof value === 'object' && 'type' in value && value.type === 'world-game-cancel' && 'id' in value && typeof value.id === 'string') {
      this.active.get(value.id)?.destroy()
      return
    }
    const parsed = gameBrowserRequest.safeParse(value)
    if (!parsed.success) return
    const { id, ...probe } = parsed.data
    if (this.active.has(id)) return
    const window = this.create(id, false)
    const deadline = setTimeout(() => window.destroy(), 18000)
    void this.check(window, probe).then(checks => send({ type: 'world-game-result', id, checks }),
      () => send({ type: 'world-game-result', id, error: 'The game did not finish loading and running in the isolated browser.' }))
      .finally(() => { clearTimeout(deadline); if (!window.isDestroyed()) window.destroy() })
  }

  close() {
    for (const window of this.active.values()) window.destroy()
  }
}
