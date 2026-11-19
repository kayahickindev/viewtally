// Every line the setup prints goes through here. Each secret the setup learns
// (the access token, the database password, the API keys, generated secrets) is
// registered first, and any line that would contain one prints *** instead.

export class Output {
  private readonly secrets = new Set<string>();

  constructor(private readonly write: (line: string) => void) {}

  /** Registers a value that must never be printed. Short values are ignored. */
  secret(value: string | null | undefined): void {
    if (value && value.length >= 6) this.secrets.add(value);
  }

  redact(text: string): string {
    let out = text;
    // Longest first, so a secret that contains another is hidden whole.
    for (const s of [...this.secrets].sort((a, b) => b.length - a.length))
      out = out.split(s).join("***");
    return out;
  }

  line(text = ""): void {
    this.write(this.redact(text));
  }

  step(title: string): void {
    this.line();
    this.line(`==> ${title}`);
  }

  info(text: string): void {
    this.line(`    ${text}`);
  }

  warn(text: string): void {
    this.line(`    WARN ${text}`);
  }
}
