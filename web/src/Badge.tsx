// The picture beside an item: the service's own mark when we have it, otherwise a letter or the kind of item. The marks
// are part of the app, because fetching them would tell someone which services a person uses.
import {
  si1password, siAnthropic, siApple, siAtlassian, siBinance, siBitbucket, siBitwarden, siCloudflare, siCoinbase,
  siDigitalocean, siDiscord, siDocker, siDropbox, siEnte, siEpicgames, siFacebook, siFigma, siGithub, siGitlab, siGodaddy,
  siGoogle, siHetzner, siHubspot, siInstagram, siLinear, siMailchimp, siMongodb, siNamecheap, siNetlify, siNotion,
  siNpm, siOkta, siOvh, siPaypal, siPorkbun, siProton, siPypi, siRailway, siReddit, siRender, siRevolut, siRubygems,
  siSentry, siShopify, siSnapchat, siSteam, siStripe, siSupabase, siTailscale, siTiktok, siTwitch, siVercel, siWise,
  siWordpress, siX, siZoom, type SimpleIcon,
} from "simple-icons";
import type { Line } from "./api";
import { KindIcon } from "./icons";

const marks: Record<string, SimpleIcon> = {
  "1password": si1password, anthropic: siAnthropic, apple: siApple, atlassian: siAtlassian, binance: siBinance,
  bitbucket: siBitbucket, bitwarden: siBitwarden, cloudflare: siCloudflare, coinbase: siCoinbase,
  digitalocean: siDigitalocean, discord: siDiscord, docker: siDocker, dropbox: siDropbox, ente: siEnte, "epic games": siEpicgames,
  facebook: siFacebook, figma: siFigma, github: siGithub, gitlab: siGitlab, "gitlab.com": siGitlab, godaddy: siGodaddy,
  google: siGoogle, hetzner: siHetzner, hubspot: siHubspot, instagram: siInstagram, linear: siLinear,
  mailchimp: siMailchimp, mongodb: siMongodb, namecheap: siNamecheap, netlify: siNetlify, notion: siNotion, npm: siNpm,
  npmjs: siNpm, okta: siOkta, ovhcloud: siOvh, paypal: siPaypal, porkbun: siPorkbun, proton: siProton, pypi: siPypi,
  railway: siRailway, reddit: siReddit, render: siRender, revolut: siRevolut, rubygems: siRubygems, sentry: siSentry,
  shopify: siShopify, snapchat: siSnapchat, steam: siSteam, stripe: siStripe, supabase: siSupabase,
  tailscale: siTailscale, tiktok: siTiktok, twitch: siTwitch, twitter: siX, vercel: siVercel, wise: siWise,
  "wordpress.com": siWordpress, x: siX, zoom: siZoom,
};

/** "accounts.google.com" is Google. */
const service = (site: string) => site.split(".").at(-2) ?? site;

export function Badge({ of }: { of: Pick<Line, "type" | "name" | "site"> }) {
  const mark = of.site ? (marks[service(of.site)] ?? marks[of.name.trim().toLowerCase()]) : undefined;
  return (
    <span className="badge" aria-hidden="true">
      {mark ? <svg viewBox="0 0 24 24" fill="currentColor"><path d={mark.path} /></svg>
        : of.type === "login" ? [...of.name][0]?.toUpperCase() : <KindIcon of={of.type} />}
    </span>
  );
}
