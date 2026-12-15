import arts from "@/assets/inspiration/arts.webp";
import artstation from "@/assets/inspiration/artstation.webp";
import awwwards from "@/assets/inspiration/awwwards.webp";
import behance from "@/assets/inspiration/behance.webp";
import commons from "@/assets/inspiration/commons.webp";
import dribbble from "@/assets/inspiration/dribbble.webp";
import light from "@/assets/inspiration/light.webp";
import met from "@/assets/inspiration/met.webp";
import nasa from "@/assets/inspiration/nasa.webp";
import nice from "@/assets/inspiration/nice.webp";
import time from "@/assets/inspiration/time.webp";
import unsplash from "@/assets/inspiration/unsplash.webp";
import worlds from "@/assets/inspiration/worlds.webp";
import zcool from "@/assets/inspiration/zcool.webp";

export const collections = [
  { id: "light", cover: light },
  { id: "worlds", cover: worlds },
  { id: "time", cover: time },
] as const;
export const categories = [
  "all",
  "design",
  "photo",
  "illustration",
  "art",
  "science",
] as const;
export type Collection = (typeof collections)[number]["id"];
export type Category = (typeof categories)[number];

export interface InspirationSite {
  categories: Exclude<Category, "all">[];
  collections: Collection[];
  cover: string;
  id: string;
  name: string;
  url: string;
}

export const sites: InspirationSite[] = [
  {
    id: "behance",
    name: "Behance",
    url: "https://www.behance.net/",
    cover: behance,
    categories: ["design"],
    collections: [],
  },
  {
    id: "unsplash",
    name: "Unsplash",
    url: "https://unsplash.com/t/nature",
    cover: unsplash,
    categories: ["photo"],
    collections: ["light"],
  },
  {
    id: "dribbble",
    name: "Dribbble",
    url: "https://dribbble.com/shots/popular/illustration",
    cover: dribbble,
    categories: ["design", "illustration"],
    collections: ["worlds"],
  },
  {
    id: "met",
    name: "The Met",
    url: "https://www.metmuseum.org/art/collection",
    cover: met,
    categories: ["art"],
    collections: ["time"],
  },
  {
    id: "artstation",
    name: "ArtStation",
    url: "https://www.artstation.com/channels/concept_art",
    cover: artstation,
    categories: ["illustration", "art"],
    collections: ["worlds"],
  },
  {
    id: "zcool",
    name: "站酷 ZCOOL",
    url: "https://www.zcool.com.cn/",
    cover: zcool,
    categories: ["design", "illustration"],
    collections: ["worlds"],
  },
  {
    id: "commons",
    name: "Wikimedia Commons",
    url: "https://commons.wikimedia.org/wiki/Commons:Featured_pictures",
    cover: commons,
    categories: ["photo", "science"],
    collections: ["light", "time"],
  },
  {
    id: "arts",
    name: "Google Arts & Culture",
    url: "https://artsandculture.google.com/explore",
    cover: arts,
    categories: ["art"],
    collections: ["time"],
  },
  {
    id: "awwwards",
    name: "Awwwards",
    url: "https://www.awwwards.com/websites/sites_of_the_day/",
    cover: awwwards,
    categories: ["design"],
    collections: [],
  },
  {
    id: "nice",
    name: "It's Nice That",
    url: "https://www.itsnicethat.com/illustration",
    cover: nice,
    categories: ["illustration", "design"],
    collections: ["worlds"],
  },
  {
    id: "nasa",
    name: "NASA Webb",
    url: "https://science.nasa.gov/mission/webb/multimedia/images/",
    cover: nasa,
    categories: ["science", "photo"],
    collections: ["light"],
  },
];

export function siteAt(index: number) {
  return sites[((index % sites.length) + sites.length) % sites.length];
}
