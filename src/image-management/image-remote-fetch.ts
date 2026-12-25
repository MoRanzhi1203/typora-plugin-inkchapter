/**
 * 远程图片下载（P4）：URL 安全校验、内容类型与大小限制、流式读取后的哈希计算。
 * 只有真实拿到图片字节才算成功；调用方仍必须写入/校验磁盘后才可标记可用。
 */

import { createHash } from 'crypto'
import {
  extensionForContentType,
  extensionFromUrl,
  imageRequestTarget,
  validateRemoteImageUrl,
} from './image-remote-url'

export type RemoteFetchErrorCode =
  | 'INVALID_URL'
  | 'NETWORK_ERROR'
  | 'CANCELLED'
  | 'HTTP_ERROR'
  | 'NOT_IMAGE'
  | 'TOO_LARGE'
  | 'EMPTY_BODY'

export interface RemoteFetchSuccess {
  ok: true
  sha256: string
  bytes: Uint8Array
  contentType: string | null
  extension: string | null
}

export interface RemoteFetchFailure {
  ok: false
  code: RemoteFetchErrorCode
  message: string
}

export type RemoteFetchResult = RemoteFetchSuccess | RemoteFetchFailure

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export async function fetchRemoteImage(
  fetchImpl: FetchLike,
  rawUrl: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<RemoteFetchResult> {
  if (signal?.aborted) {
    return { ok: false, code: 'CANCELLED', message: 'Download cancelled' }
  }
  const safety = validateRemoteImageUrl(rawUrl)
  if (!safety.ok || !safety.normalized) {
    return { ok: false, code: 'INVALID_URL', message: safety.reason ?? 'INVALID_URL' }
  }

  const target = imageRequestTarget(safety.normalized)
  const rawMedia = 'application/vnd.github.raw+json'
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, 25000)
  let response: Response | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let bytes: Uint8Array
  let contentType: string | null
  try {
    response = await fetchImpl(target.url, {
      redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal,
      ...(target.contents && { headers: { Accept: rawMedia } }),
    })
    if (!response.ok) {
      return { ok: false, code: 'HTTP_ERROR', message: response.status === 429 ? '请求过多，请稍后重试' : `HTTP ${response.status}` }
    }
    // 重定向后的最终地址同样必须通过安全校验，避免被重定向到内网。
    if (response.url) {
      const finalSafety = validateRemoteImageUrl(response.url)
      if (!finalSafety.ok) {
        return { ok: false, code: 'INVALID_URL', message: `REDIRECT_${finalSafety.reason ?? 'BLOCKED'}` }
      }
    }

    contentType = response.headers.get('content-type')
    const mime = contentType?.split(';')[0].trim().toLowerCase() ?? ''
    if (mime && !mime.startsWith('image/') && mime !== 'application/octet-stream' && !(target.contents && mime === rawMedia)) {
      return { ok: false, code: 'NOT_IMAGE', message: '响应不是图片' }
    }

    const declaredLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { ok: false, code: 'TOO_LARGE', message: String(declaredLength) }
    }

    if (response.body?.getReader) {
      reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let length = 0
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        length += chunk.value.byteLength
        if (length > maxBytes) return { ok: false, code: 'TOO_LARGE', message: '下载超过图片大小限制' }
        if (chunk.value.byteLength) chunks.push(chunk.value)
      }
      if (chunks.length === 1) bytes = chunks[0]
      else {
        bytes = new Uint8Array(length)
        let offset = 0
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      }
    } else {
      bytes = new Uint8Array(await response.arrayBuffer())
    }
    if (controller.signal.aborted) throw Error('ABORTED')
  } catch (error) {
    if (signal?.aborted || (!controller.signal.aborted && error instanceof Error && error.name === 'AbortError')) {
      return { ok: false, code: 'CANCELLED', message: '下载已取消' }
    }
    return { ok: false, code: 'NETWORK_ERROR', message: controller.signal.aborted ? '下载超时' : '网络不可用或图片地址发生重定向' }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    if (reader) {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    } else if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {})
  }
  if (bytes.byteLength === 0) {
    return { ok: false, code: 'EMPTY_BODY', message: 'empty response' }
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, code: 'TOO_LARGE', message: String(bytes.byteLength) }
  }

  return {
    ok: true,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes,
    contentType,
    extension: extensionForContentType(contentType) ?? extensionFromUrl(rawUrl),
  }
}

/** A repository read with credentials proves persistence, not that a reader can open this link. */
export async function verifyPublicImage(url: string, expected: Buffer | { sha256: string; sizeBytes: number },
  written: boolean, signal?: AbortSignal, fetcher: FetchLike = globalThis.fetch) {
  const size = Buffer.isBuffer(expected) ? expected.length : expected.sizeBytes
  for (let attempt = 0; attempt < 2 && !signal?.aborted; attempt++) {
    const result = await fetchRemoteImage(fetcher, url, size, signal)
    if (result.ok) {
      if (result.bytes.length === size && (Buffer.isBuffer(expected)
        ? expected.equals(result.bytes) : expected.sha256 === result.sha256)) return
      break
    }
    if (attempt || !written || (result.code !== 'NETWORK_ERROR' &&
      !(result.code === 'HTTP_ERROR' && /^HTTP (404|502|503|504)$/.test(result.message)))) break
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve() }
      const timer = setTimeout(finish, 650)
      signal?.addEventListener('abort', finish, { once: true })
    })
  }
  throw Error(written ? 'PUBLIC_UPLOAD_UNVERIFIED' : 'PUBLIC_IMAGE_UNVERIFIED')
}
