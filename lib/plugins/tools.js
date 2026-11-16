import os from 'node:os';
import { command } from '../core/registry.js';
import { getStat } from '../db/index.js';
import { unwrapContent } from '../core/message.js';
import { logger } from '../logger.js';
import { vaultJid } from '../core/vault.js';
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
async function extractViewOnce(m) {
    const id = m.quotedId;
    const quoted = m.quoted?.raw;
    if (!quoted && !id) {
        await m.usage('<reply to a view-once photo, video or voice note>');
        return undefined;
    }
    const from = m.quoted?.sender ? `+${m.quoted.sender.split('@')[0].split(':')[0]}` : 'unknown sender';
    const where = m.isGroup ? 'a group' : 'a DM';
    const label = (original) => `🔓 View-once from ${from} (in ${where})${original ? `\n\n${original}` : ''}`;
    for (let i = 0; i < 20 && isCapturing(id); i++)
        await sleep(500);
    const kept = getCapturedViewOnce(id);
    if (kept)
        return { ...kept, caption: label(kept.caption) };
    const found = findViewOnceMedia(quoted) ?? findPlainMedia(quoted);
    if (!found) {
        await m.reply('That message has no view-once photo, video or voice note to reveal.');
        return undefined;
    }
    if (!hasMediaKey(found.media)) {
        logger.info({ id }, 'vv: quoted view-once has a blank media key and nothing was captured');
        await m.reply("🔒 I can't open that one. WhatsApp no longer includes the media in a reply to a view-once, " +
            "so I can only reveal view-once messages I caught when they arrived (while I was running, within the last 24h). " +
            'Send .vv on the next one and it should work.');
        return undefined;
    }
    const buffer = await m.downloadContent({ [`${found.kind}Message`]: found.media });
    if (!buffer) {
        await m.reply('Could not download it. The media may have expired or already been opened elsewhere.');
        return undefined;
    }
    return {
        kind: found.kind,
        buffer,
        caption: label(found.media.caption ?? ''),
        mimetype: found.media.mimetype ?? undefined,
        ptt: found.media.ptt ?? undefined,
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
async function sendRevealed(m, jid, media) {
    if (media.kind === 'image')
        await m.client.sendMessage(jid, { image: media.buffer, caption: media.caption });
    else if (media.kind === 'video')
        await m.client.sendMessage(jid, { video: media.buffer, caption: media.caption });
    else {
        await m.client.sendMessage(jid, { audio: media.buffer, mimetype: media.mimetype ?? 'audio/ogg; codecs=opus', ptt: media.ptt ?? true });
        await m.client.sendMessage(jid, { text: media.caption });
    }
}
command({ pattern: 'vv', desc: 'Reveal a view-once. Privately to your DM', usage: '<reply>', category: 'tools', fromMe: true }, async (m) => {
    const media = await extractViewOnce(m);
    if (!media)
        return;
    const target = vaultJid(m);
    try {
        await sendRevealed(m, target, media);
        await m.react('📩');
        logger.info({ target, kind: media.kind }, 'vv: forwarded view-once to DM');
    }
    catch (err) {
        logger.error({ err, target }, 'vv: failed to forward');
        await m.reply(`Could not forward to your DM (${target.split('@')[0]}). Falling back to this chat.`);
        await sendRevealed(m, m.chat, media);
    }
});
command({ pattern: 'vvhere', desc: 'Reveal a view-once in this chat', usage: '<reply>', category: 'tools', fromMe: true }, async (m) => {
    const media = await extractViewOnce(m);
    if (!media)
        return;
    await sendRevealed(m, m.chat, media);
});
