import type { TelegramCheck } from "./flow";

/** Asks Telegram who the bot token belongs to. The token is only in the URL, never in a message. */
export async function checkTelegram(token: string, fetchFn: typeof fetch = fetch): Promise<TelegramCheck> {
  try {
    const res = await fetchFn(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(15_000) });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: { username?: string }; description?: string };
    if (body.ok) return { username: body.result?.username ?? "unknown" };
    return { error: res.status === 401 || res.status === 404 ? "token rejected" : (body.description ?? `check failed (HTTP ${res.status})`) };
  } catch (e) {
    return { error: `check failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}
