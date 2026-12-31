import { outputName, type Devices, type Live } from './devices';

/** Only the sole, confirmed output can take over the phone's volume keys. */
export function volumeTarget(s: Live | null) {
  if (!s?.me || !s.owner || s.owner === s.me || !s.queue || s.move || s.target || s.joining ||
      s.outputs.length !== 1 || s.outputs[0] !== s.owner) return null;
  const device = s.devices.find(d => d.id === s.owner);
  if (!device || !Number.isInteger(device.volume) || device.volume < 0 || device.volume > 100) return null;
  return { id: device.id, name: outputName(s, device.id), volume: device.volume,
    key: JSON.stringify([s.me, s.epoch, device.id]) };
}

export type VolumeFeedback = { name: string; volume: number; failed?: boolean };
type Client = Pick<Devices, 'live' | 'command'>;
type Burst = { route: string; volume: number };

/** Keep one request in flight and fold repeats into its successor. The route
 * changes even when the same output leaves and comes back during a hold. */
export class RemoteVolume {
  private client: Client | null = null;
  private key: string | null = null;
  private revision = 0;
  private route: string | null = null;
  private burst: Burst | null = null;

  constructor(private read: () => Client | null, private display: (value: VolumeFeedback | null) => void) {}

  sync() {
    const client = this.read();
    const key = volumeTarget(client?.live ?? null)?.key ?? null;
    if (this.client !== client || this.key !== key) {
      this.client = client;
      this.key = key;
      this.route = key ? key + '/' + ++this.revision : null;
      this.burst = null;
      this.display(null);
    }
    return this.route;
  }

  /** A slider release takes precedence over any hardware repeats still waiting. */
  cancel() {
    this.burst = null;
    this.display(null);
  }

  step(route: string, direction: number) {
    if (!route || (direction !== -1 && direction !== 1) || route !== this.sync()) return;
    const client = this.client;
    const target = volumeTarget(client?.live ?? null);
    if (!client || !target) return;
    const volume = Math.min(100, Math.max(0, (this.burst?.volume ?? target.volume) + direction * 5));
    this.display({ name: target.name, volume });
    if (this.burst) {
      this.burst.volume = volume;
    } else if (volume !== target.volume) {
      const burst = this.burst = { route, volume };
      void this.send(client, target.id, burst);
    }
  }

  private async send(client: Client, target: string, burst: Burst) {
    const current = () => this.sync() === burst.route && burst === this.burst;
    while (current()) {
      const volume = burst.volume;
      const accepted = await client.command('volume', { target, volume }, current).catch(() => false);
      if (!current()) return;
      if (!accepted) {
        const actual = volumeTarget(client.live);
        if (actual) this.display({ ...actual, failed: true });
      }
      if (!accepted || burst.volume === volume) {
        this.burst = null;
        return;
      }
    }
  }
}
