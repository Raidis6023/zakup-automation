import { pandaEmoji } from "./pandaEmoji";

type PandaEmoji = (typeof pandaEmoji)[number];
const emojiKey = (symbol: string) => symbol.replaceAll("\uFE0F", "");
const artwork = new Map<string, PandaEmoji>(pandaEmoji.map(item => [emojiKey(item.symbol), item]));

// Match complete emoji sequences before looking up artwork. In particular, a
// face inside an unsupported ZWJ sequence should never be replaced on its own.
const emojiSequence = /\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?(?:\u200D\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?)*/gu;
const emojiPresentation = /\p{Emoji_Presentation}|\uFE0F|\u20E3/u;

export function findPandaEmoji(symbol: string) {
  return artwork.get(emojiKey(symbol));
}

export function emojiMatches(text: string) {
  return text.matchAll(emojiSequence);
}

export function largeMessageEmoji(text: string) {
  const symbols: string[] = [];
  let end = 0;
  for (const match of emojiMatches(text)) {
    const [symbol] = match;
    if (symbols.length === 3 || text.slice(end, match.index).trim() || symbol.includes("\uFE0E")
      || (!findPandaEmoji(symbol) && !emojiPresentation.test(symbol))) return null;
    symbols.push(symbol);
    end = match.index + symbol.length;
  }
  return symbols.length && !text.slice(end).trim() ? symbols : null;
}
