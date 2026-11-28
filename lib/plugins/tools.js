import os from 'node:os';
import { generateWAMessageFromContent } from 'baileys';
import { command } from '../core/registry.js';
import { getStat } from '../db/index.js';
import { unwrapContent } from '../core/message.js';
import { logger } from '../logger.js';
import { tagOf, vaultJid } from '../core/vault.js';
import { findViewOnceMedia, getCapturedViewOnce, hasMediaKey, isCapturing } from '../core/viewonce-cache.js';
command({ pattern: 'jid', desc: 'Show the current chat JID', category: 'tools' }, async (m) => {
    await m.reply(`Chat: ${m.chat}\nYou: ${m.sender}`);
});
command({ pattern: 'runtime', desc: 'Host resource usage', category: 'tools' }, async (m) => {
    const mem = process.memoryUsage();
    const mb = (n) => `${(n / 1024 / 1024).toFixed(1)}MB`;
    await m.reply(`Runtime\n` +
        `• Node: ${process.version}\n` +
        `• Platform: ${os.platform()} ${os.arch()}\n` +
        `• RSS: ${mb(mem.rss)} | Heap: ${mb(mem.heapUsed)}/${mb(mem.heapTotal)}\n` +
        `• CPU: ${os.cpus()[0]?.model ?? 'unknown'} x${os.cpus().length}\n` +
        `• Load: ${os.loadavg().map((n) => n.toFixed(2)).join(', ')}`);
});
command({ pattern: 'mystats', desc: 'Your message count', category: 'tools' }, async (m) => {
    await m.reply(`You've sent ${getStat(m.sender)} messages I've seen.`);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function findViewOnce(m) {
    const id = m.quotedId;
    const quoted = m.quoted?.raw;
    if (!quoted && !id) {
        await m.reply('Reply to a view-once with .vv');
        return undefined;
    }
    const from = m.quoted?.sender ? tagOf(m.quoted.sender) : '';
    const label = (original) => [from && `🔓 ${from}`, original].filter(Boolean).join('\n');
    for (let i = 0; i < 20 && isCapturing(id); i++)
        await sleep(500);
    const kept = getCapturedViewOnce(id);
    if (kept)
        return { via: 'file', media: { ...kept, caption: label(kept.caption) } };
    const found = findViewOnceMedia(quoted) ?? findPlainMedia(quoted);
    if (!found) {
        await m.reply("That's not a view-once.");
        return undefined;
    }
    if (hasMediaKey(found.media)) {
        const buffer = await m.downloadContent({ [`${found.kind}Message`]: found.media });
        if (buffer) {
            return {
                via: 'file',
                media: {
                    kind: found.kind,
                    buffer,
                    caption: label(found.media.caption ?? ''),
                    mimetype: found.media.mimetype ?? undefined,
                    ptt: found.media.ptt ?? undefined,
                },
            };
        }
    }
    if (!hasMediaKey(found.media)) {
        logger.info({ id, kind: found.kind }, 'vv: no media key in the quote and nothing captured');
        await m.reply("WhatsApp didn't give this device that view-once, only a placeholder, so there's nothing to open. " +
            'It has to be caught when it arrives.');
        return undefined;
    }
    const { contextInfo: _drop, ...media } = found.media;
    return {
        via: 'forward',
        kind: found.kind,
        content: { [`${found.kind}Message`]: { ...media, viewOnce: false } },
        caption: label(''),
    };
}
function findPlainMedia(content) {
    const c = unwrapContent(content);
    for (const kind of ['image', 'video', 'audio']) {
        const media = c?.[`${kind}Message`];
        if (media)
            return { kind, media: media };
    }
    return undefined;
}
async function sendFound(m, jid, found) {
    if (found.via === 'forward') {
        const msg = generateWAMessageFromContent(jid, found.content, { userJid: m.client.user?.id ?? m.me });
        await m.client.relayMessage(jid, msg.message, { messageId: msg.key.id });
        if (found.caption)
            await m.client.sendMessage(jid, { text: found.caption });
        return;
    }
    const media = found.media;
    if (media.kind === 'image')
        await m.client.sendMessage(jid, { image: media.buffer, caption: media.caption });
    else if (media.kind === 'video')
        await m.client.sendMessage(jid, { video: media.buffer, caption: media.caption });
    else {
        await m.client.sendMessage(jid, { audio: media.buffer, mimetype: media.mimetype ?? 'audio/ogg; codecs=opus', ptt: media.ptt ?? true });
        if (media.caption)
            await m.client.sendMessage(jid, { text: media.caption });
    }
}
command({ pattern: 'vv', desc: 'Reveal a view-once. Privately to your DM', usage: '<reply>', category: 'tools', fromMe: true }, async (m) => {
    const found = await findViewOnce(m);
    if (!found)
        return;
    const target = vaultJid(m);
    try {
        await sendFound(m, target, found);
        await m.react('📩');
        logger.info({ target, via: found.via }, 'vv: sent view-once to DM');
    }
    catch (err) {
        logger.error({ err, target, via: found.via }, 'vv: could not send to DM');
        try {
            await sendFound(m, m.chat, found);
            await m.reply("Couldn't DM you, so it's here.");
        }
        catch (err2) {
            logger.error({ err: err2, via: found.via }, 'vv: could not send here either');
            await m.reply("Couldn't open that one, sorry.");
        }
    }
});
command({ pattern: 'vvhere', desc: 'Reveal a view-once in this chat', usage: '<reply>', category: 'tools', fromMe: true }, async (m) => {
    const found = await findViewOnce(m);
    if (!found)
        return;
    try {
        await sendFound(m, m.chat, found);
    }
    catch (err) {
        logger.error({ err, via: found.via }, 'vvhere: could not send');
        await m.reply("Couldn't open that one, sorry.");
    }
});
