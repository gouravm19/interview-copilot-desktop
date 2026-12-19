const SHORT = '[[SHORT_ANSWER]]'
const DETAILED = '[[DETAILED_ANSWER]]'

function withoutPartialMarker(value: string, marker: string): string {
  for (let length = marker.length - 1; length > 0; length--) {
    if (value.endsWith(marker.slice(0, length))) return value.slice(0, -length)
  }
  return value
}

export function answerSections(answer: string): { short: string; detailed: string } {
  const shortIndex = answer.indexOf(SHORT)
  if (shortIndex < 0) {
    if (SHORT.startsWith(answer.trimStart()) && answer.trimStart()) return { short: '', detailed: '' }
    return { short: '', detailed: answer }
  }
  const afterShort = answer.slice(shortIndex + SHORT.length)
  const detailedIndex = afterShort.indexOf(DETAILED)
  if (detailedIndex < 0) return { short: withoutPartialMarker(afterShort, DETAILED).trim(), detailed: '' }
  return {
    short: afterShort.slice(0, detailedIndex).trim(),
    detailed: afterShort.slice(detailedIndex + DETAILED.length).trim(),
  }
}
