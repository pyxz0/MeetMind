/** Parse explicit invitation fields only. Ambiguous dates are left for the user. */
export function parseMeetingInvitation(raw: string) {
  const lines = raw.split(/\r?\n/).map(line => line.trim())
  const title = lines.map(line => line.match(/^(?:会议主题|会议名称|主题|Meeting topic|Topic)\s*[:：]\s*(.+)$/i)?.[1]).find(Boolean)?.slice(0, 200) ?? ''
  const timeLine = lines.find(line => /^(?:会议时间|开始时间|时间|Time|When)\s*[:：]/i.test(line)) ?? ''
  // Only accept an explicit year, date and clock; never guess a year or timezone.
  const match = timeLine.match(/(20\d{2})[年\/.-](\d{1,2})[月\/.-](\d{1,2})日?[^\d\n]*?(\d{1,2}):(\d{2})/)
  let scheduledAt = ''
  if (match && !/(?:UTC|GMT)\s*[+-](?!0?8(?:\D|$))|美国|伦敦|东京|纽约|PST|EST|上午|下午|晚上|中午|\bAM\b|\bPM\b/i.test(timeLine)) {
    const [, y, m, d, h, min] = match
    const iso = `${y}-${m!.padStart(2, '0')}-${d!.padStart(2, '0')}T${h!.padStart(2, '0')}:${min}:00+08:00`
    const parsed = new Date(iso)
    if (Number(h) < 24 && Number(min) < 60 && Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 &&
      new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))).getUTCDate() === Number(d) && !Number.isNaN(parsed.getTime())) scheduledAt = iso
  }
  return { title, scheduledAt }
}

/** Invitations for an in-person meeting may contain only a title and time. */
export function invitationJoinText(raw: string) {
  const text = raw.trim()
  if (!text) return undefined
  const parsed = parseMeetingInvitation(text)
  const otherLines = text.split(/\r?\n/).filter(line => !/^\s*(?:会议主题|会议名称|主题|Meeting topic|Topic|会议时间|开始时间|时间|Time|When)\s*[:：]/i.test(line)).join('\n')
  // Preserve any potential link/code for the server's existing validation, including invalid input.
  const hasJoinInput = /[a-z][a-z\d+.-]*:\/\/|(?:腾讯会议|会议号|会议\s*ID|Meeting\s*ID)|^\s*\d[\d\s-]*$/im.test(otherLines)
  return (parsed.title || parsed.scheduledAt) && !hasJoinInput ? undefined : text
}
