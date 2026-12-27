export type AdapterKind = "rss" | "atom" | "github_atom" | "json" | "hn_json" | "html" | "playwright";
export type SourceCategory = "model_labs" | "big_tech_hardware" | "open_weight" | "inference_engines" | "platform" | "research" | "community" | "newsletters" | "product_launches" | "benchmarks" | "tech_press" | "coding_agents";
export interface SourceDef { id: string; name: string; url: string; adapter: AdapterKind; category: SourceCategory; weight: number; contextOnly: boolean; enabled: boolean; official: boolean; parser?: "hf_daily_papers" | "hf_models" | "hf_spaces" | "page_context" | "github_trending"; arxiv?: boolean; }
export interface RawItem { title: string; url: string; excerpt: string; fullText: string; publishedAt: string | null; author: string | null; }
export interface AdapterContext { getText(url: string): Promise<string>; getJson<T = unknown>(url: string): Promise<T>; renderPage(url: string): Promise<{ finalUrl: string; html: string }>; }
