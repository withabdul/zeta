import type { Media, Trust } from "@zeta/core";

// One event type for all channels (06). The adapter converts channel messages to it and back.

export interface InboundEvent {
  id: string;
  kind: "message" | "command" | "heartbeat" | "cron" | "trigger" | "approval" | "answer";
  /** "cli" | "telegram" | ... */
  channel: string;
  sender: { id: string; trust: Trust };
  /** Channel chat or thread. */
  conversationId: string;
  text?: string;
  /** Images and videos of the message, saved to disk by the adapter. */
  attachments?: Media[];
  /** kind "approval": the owner's answer to an approval request. */
  approval?: { id: string; ok: boolean };
  /** kind "answer": the sender's answer to a yes/no question (Questions). */
  answer?: { id: string; ok: boolean };
  at: string;
}

export interface Button {
  label: string;
  /** Sent back in an InboundEvent of kind "approval" or "answer". */
  data: string;
}

export interface OutboundMessage {
  text: string;
  buttons?: Button[];
  /** The text is Markdown from the model. A channel with capabilities.markdown shows it formatted; others send it as it is. */
  markdown?: boolean;
}

export interface ChannelAdapter {
  readonly channel: string;
  start(onEvent: (e: InboundEvent) => void): Promise<void>;
  send(conversationId: string, msg: OutboundMessage): Promise<void>;
  /** Shows "typing" in the chat for a few seconds. Optional. */
  typing?(conversationId: string): Promise<void>;
  stop(): Promise<void>;
  capabilities: { markdown: boolean; maxLength: number; buttons: boolean; files: boolean };
}

/** Session key for a chat (06): channel + conversationId. */
export const sessionKey = (e: Pick<InboundEvent, "channel" | "conversationId">) => `${e.channel}:${e.conversationId}`;
