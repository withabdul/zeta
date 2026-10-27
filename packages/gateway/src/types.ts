import type { Trust } from "@zeta/core";

// One event type for all channels (06). The adapter converts channel messages to it and back.

export interface Attachment {
  name: string;
  mime: string;
  path: string;
}

export interface InboundEvent {
  id: string;
  kind: "message" | "command" | "heartbeat" | "cron" | "trigger" | "approval";
  /** "cli" | "telegram" | ... */
  channel: string;
  sender: { id: string; trust: Trust };
  /** Channel chat or thread. */
  conversationId: string;
  text?: string;
  attachments?: Attachment[];
  /** kind "approval": the owner's answer to an approval request. */
  approval?: { id: string; ok: boolean };
  at: string;
}

export interface Button {
  label: string;
  /** Sent back in an InboundEvent of kind "approval". */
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
