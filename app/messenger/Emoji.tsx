import Image from "next/image";
import type { ReactNode } from "react";
import { emojiMatches, findPandaEmoji } from "./emojiText";
import styles from "./messenger.module.css";

export function Emoji({ symbol, decorative = false }: { symbol: string; decorative?: boolean }) {
  const item = findPandaEmoji(symbol);
  if (!item) return <span aria-hidden={decorative || undefined}>{symbol}</span>;
  return <Image unoptimized className={styles.emojiArt} src={`/panda/messenger/emoji/${item.asset}.webp`}
    alt={decorative ? "" : item.label} width={256} height={256} />;
}

export function EmojiText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of emojiMatches(text)) {
    const [symbol] = match;
    if (!findPandaEmoji(symbol)) continue;
    parts.push(text.slice(end, match.index), <Emoji key={match.index} symbol={symbol} />);
    end = match.index + symbol.length;
  }
  return <>{parts}{text.slice(end)}</>;
}

export function MessageText({ text, large }: { text: string; large: string[] | null }) {
  return large
    ? <div className={styles.largeEmoji} data-count={large.length}>
        {large.map((symbol, index) => <Emoji key={index} symbol={symbol} />)}
      </div>
    : <p>{text.split(/(https?:\/\/[^\s<>"]+|\*\*[^*\n]+\*\*|~~[^~\n]+~~|_[^_\n]+_|`[^`\n]+`)/gi).map((part,i)=>{
      if(i%2===0)return <EmojiText key={i} text={part}/>;
      if(/^https?:/i.test(part)){
        let url:URL;
        try{url=new URL(part)}catch{return part}
        const section=typeof location!=="undefined"&&url.origin===location.origin?url.pathname.split("/")[1]:"";
        const labels:Record<string,string>={tasks:"Открыть задачу",orders:"Открыть заказ","sku-list":"Открыть артикул",ozon:"Ozon",wildberries:"Wildberries","yandex-market":"Яндекс Маркет",analytics:"Аналитика",messenger:"К сообщению"};
        return <a key={i} href={url.href} title={part} target="_blank" rel="noopener noreferrer">{Object.hasOwn(labels,section)?labels[section]+" ↗":part}</a>
      }
      if(part.startsWith("**"))return <b key={i}>{part.slice(2,-2)}</b>;
      if(part.startsWith("~~"))return <s key={i}>{part.slice(2,-2)}</s>;
      if(part.startsWith("_"))return <i key={i}>{part.slice(1,-1)}</i>;
      return <code key={i}>{part.slice(1,-1)}</code>
    })}</p>;
}
