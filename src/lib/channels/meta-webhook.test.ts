import { describe, expect, it } from 'vitest'
import { parseMetaWebhook } from './meta-webhook'

describe('parseMetaWebhook', () => {
  it('parses a Messenger DM and skips echoes', () => {
    const events = parseMetaWebhook({
      object: 'page',
      entry: [
        {
          id: 'PAGE1',
          time: 1700000000000,
          messaging: [
            {
              sender: { id: 'PSID1' },
              recipient: { id: 'PAGE1' },
              timestamp: 1700000000000,
              message: { mid: 'm_1', text: 'Halo kak' },
            },
            {
              sender: { id: 'PAGE1' },
              recipient: { id: 'PSID1' },
              timestamp: 1700000001000,
              message: { mid: 'm_2', text: 'echo', is_echo: true },
            },
            { sender: { id: 'PSID1' }, recipient: { id: 'PAGE1' }, read: { watermark: 1 } },
          ],
        },
      ],
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      channelType: 'facebook',
      assetId: 'PAGE1',
      conversationChannel: 'facebook',
      sender: { externalId: 'PSID1' },
      message: { externalId: 'm_1', text: 'Halo kak', contentType: 'text' },
    })
    expect(events[0].message.receivedAt).toBe(new Date(1700000000000).toISOString())
  })

  it('parses an Instagram DM image attachment', () => {
    const [ev] = parseMetaWebhook({
      object: 'instagram',
      entry: [
        {
          id: 'IG1',
          messaging: [
            {
              sender: { id: 'IGSID9' },
              recipient: { id: 'IG1' },
              timestamp: 1700000000000,
              message: { mid: 'ig_m', attachments: [{ type: 'image', payload: { url: 'https://cdn/x.jpg' } }] },
            },
          ],
        },
      ],
    })
    expect(ev).toMatchObject({
      channelType: 'instagram',
      conversationChannel: 'instagram',
      message: { contentType: 'image', mediaUrl: 'https://cdn/x.jpg', text: null },
    })
  })

  it('parses Facebook Page comments and ignores the Page’s own and edits', () => {
    const events = parseMetaWebhook({
      object: 'page',
      entry: [
        {
          id: 'PAGE1',
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: 'POST_1_C1',
                post_id: 'PAGE1_POST1',
                from: { id: 'USER1', name: 'Budi' },
                message: 'Harga berapa?',
                created_time: 1700000000,
              },
            },
            {
              field: 'feed',
              value: { item: 'comment', verb: 'add', comment_id: 'C2', from: { id: 'PAGE1', name: 'Toko' }, message: 'reply' },
            },
            {
              field: 'feed',
              value: { item: 'comment', verb: 'edited', comment_id: 'C3', from: { id: 'USER1' }, message: 'x' },
            },
          ],
        },
      ],
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      conversationChannel: 'facebook_comment',
      sender: { externalId: 'USER1', name: 'Budi' },
      message: {
        externalId: 'POST_1_C1',
        text: 'Harga berapa?',
        metadata: { comment_id: 'POST_1_C1', post_id: 'PAGE1_POST1' },
      },
    })
  })

  it('parses Instagram comments and ignores the account’s own replies', () => {
    const events = parseMetaWebhook({
      object: 'instagram',
      entry: [
        {
          id: 'IG1',
          time: 1700000000,
          changes: [
            {
              field: 'comments',
              value: { id: 'IGC1', text: 'Ready kak?', from: { id: 'U2', username: 'sari' }, media: { id: 'MEDIA1', media_product_type: 'FEED' } },
            },
            { field: 'comments', value: { id: 'IGC2', text: 'Ready', from: { id: 'IG1', username: 'toko' }, media: { id: 'MEDIA1' } } },
          ],
        },
      ],
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      conversationChannel: 'instagram_comment',
      sender: { externalId: 'U2', username: 'sari' },
      message: { externalId: 'IGC1', metadata: { comment_id: 'IGC1', post_id: 'MEDIA1' } },
    })
  })

  it('ignores WhatsApp and malformed payloads', () => {
    expect(parseMetaWebhook({ object: 'whatsapp_business_account', entry: [] })).toEqual([])
    expect(parseMetaWebhook(null)).toEqual([])
    expect(parseMetaWebhook({ object: 'page', entry: [{}] })).toEqual([])
  })
})
