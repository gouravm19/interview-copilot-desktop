export function createSilenceTrigger(onQuestion: (question: string) => void, getDelayMs: () => number = () => 1300) {
  let finalText = ''
  let interimText = ''
  let interimOriginal = ''
  let interimPrefix = ''
  let interimStart: number | undefined
  let submittedInterim: { text: string; prefix: string; start: number | undefined } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const resetPending = () => {
    clearTimeout(timer)
    timer = undefined
    finalText = ''
    interimText = ''
    interimOriginal = ''
    interimPrefix = ''
    interimStart = undefined
  }
  const clear = () => {
    resetPending()
    submittedInterim = undefined
  }
  const onTranscript = (text: string, isFinal: boolean, start?: number) => {
    let current = text.trim()
    let prefix = ''
    if (!current) return
    if (submittedInterim) {
      const sameSegment =
        start !== undefined && submittedInterim.start !== undefined
          ? start === submittedInterim.start
          : current.toLowerCase().startsWith(submittedInterim.text.toLowerCase())
      if (sameSegment) {
        const submittedText = submittedInterim.text
        const addition = current.toLowerCase().startsWith(submittedText.toLowerCase())
          ? current
              .slice(submittedText.length)
              .replace(/^[\s.,!?;:]+/, '')
              .trim()
          : ''
        prefix = submittedInterim.prefix
        if (isFinal) submittedInterim = undefined
        if (!addition) return
        current = [prefix, current].filter(Boolean).join(' ')
      } else {
        submittedInterim = undefined
      }
    }

    const previous = [finalText, interimText].filter(Boolean).join(' ')
    if (isFinal) {
      finalText = [finalText, current].filter(Boolean).join(' ')
      interimText = ''
      interimOriginal = ''
      interimPrefix = ''
      interimStart = undefined
    } else {
      interimText = current
      interimOriginal = text.trim()
      interimPrefix = prefix
      interimStart = start
    }
    const question = [finalText, interimText].filter(Boolean).join(' ')
    if (question === previous && timer) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      const pendingQuestion = [finalText, interimText].filter(Boolean).join(' ').trim()
      if (interimText)
        submittedInterim = {
          text: interimOriginal,
          prefix: [finalText, interimPrefix].filter(Boolean).join(' '),
          start: interimStart,
        }
      resetPending()
      if (pendingQuestion) onQuestion(pendingQuestion)
    }, getDelayMs())
  }
  return { onTranscript, clear }
}
