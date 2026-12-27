import type { ConversationService } from "./conversation.js";
import type { Store } from "./store.js";

export interface SchedulerRunResult {
  readonly remindersSent: number;
  readonly handoffsEscalated: number;
  readonly paymentRechecksChecked: number;
  readonly paymentRechecksConfirmed: number;
  readonly paymentRechecksPending: number;
  readonly paymentRechecksFailed: number;
  readonly writeIntentsChecked: number;
  readonly writeIntentsConfirmed: number;
  readonly writeIntentsPending: number;
  readonly writeIntentsConflicts: number;
  readonly writeIntentsFailed: number;
}

const EMPTY_RESULT: SchedulerRunResult = {
  remindersSent: 0,
  handoffsEscalated: 0,
  paymentRechecksChecked: 0,
  paymentRechecksConfirmed: 0,
  paymentRechecksPending: 0,
  paymentRechecksFailed: 0,
  writeIntentsChecked: 0,
  writeIntentsConfirmed: 0,
  writeIntentsPending: 0,
  writeIntentsConflicts: 0,
  writeIntentsFailed: 0,
};

export class Scheduler {
  readonly #store: Store;
  readonly #conversations: ConversationService;
  readonly #intervalMs: number;
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(store: Store, conversations: ConversationService, intervalMs: number) {
    this.#store = store;
    this.#conversations = conversations;
    this.#intervalMs = intervalMs;
  }

  start(options: { unref?: boolean } = {}): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => {
      void this.runOnce().catch((error: unknown) => {
        const name = error instanceof Error ? error.name : "UnknownError";
        process.stderr.write(`Scheduler run failed: ${name}\n`);
      });
    }, this.#intervalMs);
    if (options.unref !== false && typeof this.#timer.unref === "function") this.#timer.unref();
  }

  stop(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async runOnce(now = new Date()): Promise<SchedulerRunResult> {
    if (this.#running) return EMPTY_RESULT;
    this.#running = true;
    let remindersSent = 0;
    let handoffsEscalated = 0;
    let paymentRechecksChecked = 0;
    let paymentRechecksConfirmed = 0;
    let paymentRechecksPending = 0;
    let paymentRechecksFailed = 0;
    let writeIntentsChecked = 0;
    let writeIntentsConfirmed = 0;
    let writeIntentsPending = 0;
    let writeIntentsConflicts = 0;
    let writeIntentsFailed = 0;
    try {
      const reminderIds = await this.#store.listDueReminderIds(now);
      for (const id of reminderIds) {
        try {
          if (await this.#conversations.sendReminderIfDue(id, now)) remindersSent += 1;
        } catch (error) {
          const name = error instanceof Error ? error.name : "UnknownError";
          process.stderr.write(`Reminder failed for ${id}: ${name}\n`);
        }
      }
      const handoffIds = await this.#store.listDueHandoffIds(now);
      for (const id of handoffIds) {
        try {
          if (await this.#conversations.escalateHandoffIfDue(id, now)) handoffsEscalated += 1;
        } catch (error) {
          const name = error instanceof Error ? error.name : "UnknownError";
          process.stderr.write(`Handoff escalation failed for ${id}: ${name}\n`);
        }
      }
      try {
        const paymentRecovery = await this.#conversations.reconcileDuePaymentRechecks(now);
        paymentRechecksChecked = paymentRecovery.checked;
        paymentRechecksConfirmed = paymentRecovery.confirmed;
        paymentRechecksPending = paymentRecovery.pending;
        paymentRechecksFailed = paymentRecovery.failed;
      } catch (error) {
        const name = error instanceof Error ? error.name : "UnknownError";
        process.stderr.write(`Payment recheck recovery failed: ${name}\n`);
      }
      try {
        const recovery = await this.#conversations.reconcileDueWriteIntents(now);
        writeIntentsChecked = recovery.checked;
        writeIntentsConfirmed = recovery.confirmed;
        writeIntentsPending = recovery.pending;
        writeIntentsConflicts = recovery.conflicts;
        writeIntentsFailed = recovery.failed + recovery.skipped;
      } catch (error) {
        const name = error instanceof Error ? error.name : "UnknownError";
        process.stderr.write(`Write intent recovery failed: ${name}\n`);
      }
    } finally {
      this.#running = false;
    }
    return {
      remindersSent,
      handoffsEscalated,
      paymentRechecksChecked,
      paymentRechecksConfirmed,
      paymentRechecksPending,
      paymentRechecksFailed,
      writeIntentsChecked,
      writeIntentsConfirmed,
      writeIntentsPending,
      writeIntentsConflicts,
      writeIntentsFailed,
    };
  }
}
