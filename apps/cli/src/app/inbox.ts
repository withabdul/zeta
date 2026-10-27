import { saveConfig } from "@zeta/config";
import { dim, err, info, type Screen } from "./screen";

// Messages typed while the agent works. Steer: in after the next tool call. Queue: after the agent stops.

export class Inbox {
  /** Steer messages that the engine has not taken yet. What is left when the turn ends runs next. */
  private readonly steered: string[] = [];
  /** Lines that run after the turn, in order, as if the owner typed them. */
  private readonly queued: string[] = [];
  private readonly screen: Screen;
  private steerOn: boolean;

  constructor(screen: Screen, steerOn: boolean) {
    this.screen = screen;
    this.steerOn = steerOn;
  }

  status(): string {
    const parts = [this.steerOn ? "steer on · Enter steers" : "steer off · Enter queues"];
    if (this.steered.length) parts.push(`${this.steered.length} steer waiting`);
    if (this.queued.length) parts.push(`${this.queued.length} queued`);
    return parts.join(" · ");
  }

  updateStatus = () => this.screen.live?.setStatus(this.status());

  /** The engine takes the steer messages after its next tool call. */
  takeSteer = (): string[] => {
    const texts = this.steered.splice(0);
    if (texts.length) {
      this.screen.show(dim(`↳ steer sent to the agent (${texts.length})`));
      this.updateStatus();
    }
    return texts;
  };

  /** A prompt typed while the agent works: it steers when steer is on, else it goes in the queue. */
  add(text: string) {
    if (!this.steerOn) return this.queue(text);
    this.steered.push(text);
    this.screen.show(dim(`↳ steer: ${text}`));
    this.updateStatus();
  }

  /** Takes the saved setting without saving or showing it, for the setup that has saved it already. */
  useSteer(on: boolean) {
    this.steerOn = on;
  }

  setSteer(on: boolean | undefined, error?: string) {
    if (error) this.screen.show(err(error));
    else if (on !== undefined) {
      this.steerOn = on;
      saveConfig({ steer: on });
    }
    this.screen.show(info("steer", this.steerOn ? "on" : "off"));
    this.updateStatus();
  }

  queue(text: string | undefined) {
    const { show } = this.screen;
    if (text === "clear") {
      this.queued.length = 0;
      show(info("queue", "empty"));
    } else if (text) {
      this.queued.push(text);
      show(dim(`↳ queued: ${text}`));
    } else if (!this.queued.length) show(info("queue", "empty"));
    else show([dim("queue:"), ...this.queued.map((q, i) => `  ${dim(`${i + 1}.`)} ${q}`)].join("\n"));
    this.updateStatus();
  }

  /** The next line that runs without the owner: steer messages the agent did not take, then the queue. */
  next(): { line: string; from: string } | undefined {
    if (this.steered.length) return { line: this.steered.splice(0).join("\n\n"), from: "steer" };
    const line = this.queued.shift();
    return line === undefined ? undefined : { line, from: "queued" };
  }
}
