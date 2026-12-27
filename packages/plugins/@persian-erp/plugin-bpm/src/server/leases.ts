import { randomUUID } from 'crypto';
import os from 'os';
import { Op } from '@nocobase/database';
import type PluginBpmServer from './plugin';

export const LEASES_COLLECTION = 'bpmLeases';

/**
 * Leases in the database for the plugin's timed work, so that in a cluster one app instance runs each job: the look
 * for changed instances, the monitoring round and the nightly cleanup. The holder renews its lease on each round; when
 * it stops or dies, another instance takes the job once the lease runs out. The database is the one all the app
 * instances share, so this needs no lock adapter. Clocks of the instances may differ by a moment, which leases of tens
 * of seconds or more leave room for.
 */
export class BpmLeases {
  /** This app instance; a restart is a new holder. */
  readonly holder = `${os.hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;

  constructor(private bpm: PluginBpmServer) {}

  private get model() {
    return this.bpm.db.getModel(LEASES_COLLECTION);
  }

  /** Takes the lease `name` for `ttlMs` from now, or keeps it; false while another instance holds it. */
  async hold(name: string, ttlMs: number) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    const [count] = await this.model.update(
      { holder: this.holder, expiresAt },
      {
        where: { name, [Op.or]: [{ holder: this.holder }, { expiresAt: { [Op.lt]: now } }] },
        hooks: false,
      },
    );
    if (count) return true;
    try {
      await this.model.create({ name, holder: this.holder, expiresAt }, { hooks: false });
      return true;
    } catch (error) {
      // The row is there, held by another instance; or another one made it just now.
      if ((error as Error).name === 'SequelizeUniqueConstraintError') return false;
      throw error;
    }
  }

  /** Gives the lease up, so another instance takes the job at its next round. */
  async release(name: string) {
    await this.model.update(
      { expiresAt: new Date(0) },
      { where: { name, holder: this.holder }, hooks: false },
    );
  }
}

export default BpmLeases;
