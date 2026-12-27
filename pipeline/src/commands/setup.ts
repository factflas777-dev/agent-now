import { setupZernioAccounts } from "../publish/preflight";

export async function run(_args: string[], _flags: Record<string, string | boolean>): Promise<void> {
  const result = await setupZernioAccounts({ rootDir: process.cwd(), env: process.env });
  console.log(JSON.stringify({ configPath: result.configPath, accounts: result.accounts }));
}
