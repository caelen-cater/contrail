# Fonts

| File | What it is |
|---|---|
| `mona-sans.woff2` | Mona Sans, variable: width 75 to 125, weight 200 to 900, optical size 0 to 100 |
| `mona-sans-mono.woff2` | Mona Sans Mono, variable: weight 200 to 900 |
| `LICENSE-Mona-Sans.txt` | The SIL Open Font License 1.1 they come under |

Both come from https://github.com/github/mona-sans at commit `4bc6ba8b354c36b4fb66d32cd67b4c1f2beb0a06`
(`fonts/webfonts/variable/MonaSansVF[wdth,opsz,wght].woff2` and `MonaSansMonoVF[wght].woff2`, version 2.027).

They are byte for byte the files GitHub publishes. Keep them that way: the licence reserves the name "Mona",
so a subset, a static cut or any other changed copy may not be called Mona Sans. Where a changed copy is
needed (the kiosk overlay cannot read variable fonts) it gets a name of its own, as
`apps/receiver-linux/assets/fonts/build.py` does.

Check a copy against the source:

    sha256sum design/fonts/*.woff2

    034552e40f30aab5d5b4ede4d4f29fd38c3b93d923fcec90775fd488276122ef  design/fonts/mona-sans-mono.woff2
    875ad1fab0c1f4854927fa8086963fb6ddd4608b04a58b267cddf8a9d78f80d3  design/fonts/mona-sans.woff2
