export interface TelegramWinnerDisplayEntry {
  ticketNumber?: number | null;
  winnerName?: string | null;
  winnerPhone?: string | null;
  prizeLabel?: string | null;
}

export function escapeDrawHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Formats manual / official draw winners into clean Telegram HTML lines labeled
 * Winner 1, Winner 2, ... with ticket #, name, phone number (when recorded), and prize.
 */
export function formatDrawWinnersTelegramLines(
  winners: TelegramWinnerDisplayEntry[],
  fallbackWinningNumber: number,
): string {
  if (winners.length === 0) {
    return `🎟 Lucky Winning Number: <b>#${fallbackWinningNumber}</b>`;
  }

  return winners
    .map((w, idx) => {
      const ticket = w.ticketNumber ?? fallbackWinningNumber;
      const cleanName = w.winnerName ? String(w.winnerName).trim() : '';
      const cleanPhone = w.winnerPhone ? String(w.winnerPhone).trim() : '';
      const cleanPrize = w.prizeLabel ? String(w.prizeLabel).trim() : '';

      const namePart =
        cleanName && cleanName !== cleanPhone ? ` — <b>${escapeDrawHtml(cleanName)}</b>` : '';
      const phonePart = cleanPhone ? ` — 📞 <code>${escapeDrawHtml(cleanPhone)}</code>` : '';
      const prizePart = cleanPrize ? ` (${escapeDrawHtml(cleanPrize)})` : '';

      return `🏆 <b>Winner ${idx + 1}:</b> 🎟 <b>#${ticket}</b>${namePart}${phonePart}${prizePart}`;
    })
    .join('\n');
}
