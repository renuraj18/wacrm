import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  interactivePayloadPreviewText,
  validateInteractivePayload,
  type InteractiveCtaUrlPayload,
} from './interactive'
import { sendInteractiveCtaUrl } from './meta-api'

const valid: InteractiveCtaUrlPayload = {
  kind: 'cta_url',
  body: 'Tap below to join our Local Business Group',
  button_label: 'Join Group',
  url: 'https://chat.whatsapp.com/ABCdef123',
}

describe('validateInteractivePayload — cta_url', () => {
  it('accepts a well-formed link button', () => {
    expect(validateInteractivePayload(valid)).toEqual({ ok: true })
  })

  it('requires a label', () => {
    expect(validateInteractivePayload({ ...valid, button_label: ' ' }).ok).toBe(false)
  })

  it('rejects a label over 20 chars', () => {
    expect(
      validateInteractivePayload({ ...valid, button_label: 'x'.repeat(21) }).ok,
    ).toBe(false)
  })

  it.each(['', 'https://', 'chat.whatsapp.com/abc', 'javascript:alert(1)', 'ftp://x.com'])(
    'rejects bad url %j',
    (url) => {
      expect(validateInteractivePayload({ ...valid, url }).ok).toBe(false)
    },
  )

  it('previews as the body, or [link] when empty', () => {
    expect(interactivePayloadPreviewText(valid)).toBe(valid.body)
    expect(interactivePayloadPreviewText({ ...valid, body: '' })).toBe('[link]')
  })
})

describe('sendInteractiveCtaUrl', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('posts a cta_url interactive payload', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await sendInteractiveCtaUrl({
      phoneNumberId: 'PN',
      accessToken: 'TOKEN',
      to: '919000000000',
      bodyText: valid.body,
      buttonLabel: valid.button_label,
      url: valid.url,
      footerText: 'Shanthi Tex',
    })

    expect(res).toEqual({ messageId: 'wamid.1' })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const sent = JSON.parse(init.body as string)
    expect(sent.type).toBe('interactive')
    expect(sent.interactive).toEqual({
      type: 'cta_url',
      body: { text: valid.body },
      footer: { text: 'Shanthi Tex' },
      action: {
        name: 'cta_url',
        parameters: { display_text: 'Join Group', url: valid.url },
      },
    })
  })

  it('throws before the network call on a bad url', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      sendInteractiveCtaUrl({
        phoneNumberId: 'PN',
        accessToken: 'T',
        to: '919000000000',
        bodyText: 'hi',
        buttonLabel: 'Go',
        url: 'not a url',
      }),
    ).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
