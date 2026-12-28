// These exit codes are shared with both native review programs. Legacy generic
// exit codes and unexpected output fail closed.
class ReviewFailure extends Error {}

export function reviewFailureMessage(error) {
  return error instanceof ReviewFailure ? error.message : undefined
}

export function reviewResponse(result,decode) {
  if (result.error?.code==='ETIMEDOUT') throw new ReviewFailure('REVIEW_TIMEOUT')
  if (!result.error && !result.signal) {
    if (result.status===20) throw new ReviewFailure('REVIEW_REJECTED')
    if (result.status===21) throw new ReviewFailure('REVIEW_CANCELLED')
    if (result.status===0 && typeof result.stdout==='string') {
      try { return decode(result.stdout) } catch { throw new ReviewFailure('REVIEW_FAILED') }
    }
  }
  throw new ReviewFailure('REVIEW_FAILED')
}
