import Link from "next/link";
import { marketplaceSections, marketplaceHref, type MarketplaceSlug, type MarketplaceSection } from "./marketplace-navigation";

type Section = "overview" | "ab-test" | MarketplaceSection;
export default function MarketplaceTabs({ market, active = "overview" }: { market: MarketplaceSlug; active?: Section }) {
  const current = active === "overview" ? "sales" : active;
  return (
    <nav className="my-4 flex flex-wrap gap-2" aria-label="Разделы площадки">
      {marketplaceSections(market).map(({path, label}) => (
        <Link key={path} href={marketplaceHref(market, path)}
          className={"rounded-md border border-current/20 px-3 py-2" + (path === current ? " font-semibold" : "")}
          aria-current={path === current ? "page" : undefined}>{label}</Link>
      ))}
    </nav>
  );
}
