# 🚌 Onde? — Circular UFRPE (Campus Dois Irmãos)

Aplicação web instalável (**PWA**) e aplicativo **Android nativo (`.apk`)** de rastreamento colaborativo (*crowdsourcing* sem hardware embarcado) para o ônibus **Circular da UFRPE — Campus Dois Irmãos (Recife/PE)**, com identidade oficial da **UFRPE** (**Azul `#1b2d4f`**, **Amarelo Ouro `#f9b233`** e **Vermelho `#b61823`**).

---

## ✨ Funcionalidades principais

- **Interface minimalista mobile-first (Android / iOS):** cabeçalho fino de 1 linha (`56 px`), controles flutuantes sobre o mapa, menu compacto `☰`, barra fixa no polegar para as 3 ações principais (`Onde?`, `Vi o Circular!`, `Estou nele`) e zero estouro lateral.
- **Traçado 100% interno do Campus Dois Irmãos (grafo viário offline da UFRPE):**
  - **☀️ Rota Diurna (`07:00–18:00` · 11 paradas · ~4,9 km):** Zootecnia → CEGOE → reta da Praça do CEGOE → Física e Matemática → Reitoria → Biblioteca Central → Agricultora → Veterinária → Biblioteca Setorial → contorno completo atrás da Pesca → CEAGRI II → Próximo Departamento de Ciência Florestal → Prefeitura do Campus → Rua Esperança → Transrural → oeste do DLCH → estacionamento P → CENAPESQ → CEGOE → Zootecnia.
  - **🌆 Transição (`18:00–19:00` · 10 paradas · ~4,4 km):** alternância automática às **18:00** (horário de Recife), removendo o contorno de **Pesca (`🔒` fechada às 18h)** e mantendo **Zootecnia** até às 19:00.
  - **🌙 Rota Noturna (`19:00–22:30` · 9 paradas · ~3,4 km):** alternância automática às **19:00** (horário de Recife), removendo **Pesca (`18h`) e Zootecnia (`19h`)** (`🔒` fechados) e mantendo **Ciência Florestal** e **Prefeitura do Campus**.
- **Espera real de ~10 min + Engenharia inspirada em Uber, Waze e Google Maps (*clean-room*):**
  - **Uber:** **Filtro de Kalman 1D** no GPS, **deslize suave na curva** quando em movimento (mantendo o ícone **100% estático com selo `P`** nas esperas de ~10 min) e **faixa de ETA realista (`X–Y min`)**.
  - **Waze:** validação bilateral (**`👍 Está lá`** / **`💨 Já saiu`**) com decaimento por meia-vida, ***Trust Score* silencioso** anti-trollagem e **card contextual por proximidade (`≤ 120 m`)**.
  - **Google Maps:** **padrão histórico por faixa de 30 min** (transparente no *cold start*), **feedback pós-viagem em 1 toque** (lotação + rampa PCD) e **GPS adaptativo com economia de bateria** (`6 s` em movimento → `20 s` parado na parada → `25 s` em bateria baixa).
- **🧭 Modo Tour Guiado (6 passos com *spotlight*):** abre automaticamente na primeira abertura e pode ser revisto no menu `☰`.
- **🎓 Portal do Estudante (Login opcional, Score & Via de Mão Dupla):**
  - Login 100% opcional (`scrypt` + *salt*), **confirmação de e-mail por código**, **pareamento automático de nome com e-mail `@ufrpe.br`** (selo 🎓 só após confirmar) e **filtro rigoroso anti-baixo-calão / anti-nomes esdrúxulos** (no navegador e no servidor).
  - Painel **⭐ Meu Score** (saldo gastável separado do XP vitalício) e loja **🎁 Trocar Pontos** com selos ativos na hora e **vouchers verificáveis (`ONDE-UFRPE-XXXX-XXXX`)** para parceiros/extensão na UFRPE.
- **🛡️ Editor de Paradas, simulador e troca global de turno restritos a Administradores:** ocultos para alunos e protegidos no servidor com `403 Forbidden`. A chave local é gerada automaticamente em `data/admin.key` (fora do Git); em produção, configure `ONDE_ADMIN_KEY` e/ou `ONDE_ADMIN_EMAILS`.
- **🎟️ Vouchers verificáveis por parceiros:** cada parceiro (cantina, copiadora, equipe do projeto) recebe um PIN e valida os códigos em `/parceiro.html`. O voucher é marcado como usado e não pode ser usado de novo; o aluno vê "Usado" no app.
- **📊 Painel admin (`/admin.html`):** números de uso por dia, moderação de relatos e alertas, bloqueio de aparelhos, cadastro de parceiros (PIN mostrado uma única vez) e lista de vouchers.
- **💾 Backup diário automático:** cópia diária dos dados (sem sessões de login), guardada por 14 dias. No painel admin dá para baixar, fazer um backup na hora e restaurar; antes de restaurar, o estado atual é salvo automaticamente.
- **💸 Econômico no plano grátis:** na Netlify o app consulta o servidor conforme a atividade (8 s com GPS ao vivo, 15 s com relato recente, 30 s sem informação, 2 min fora do horário) e para de consultar em segundo plano. As leituras usam um blob pequeno e ficam alguns segundos no cache da CDN.
- **🔒 Segurança e privacidade (LGPD):** IDs de aparelho nunca aparecem para outros alunos (só um pseudônimo SHA-256), limites contra fraude de pontos (teto diário e votos amortecidos por rede), bloqueio de força bruta no login, sessões com validade de 30 dias guardadas só como hash, exclusão de conta pelo próprio app e [Política de Privacidade](public/privacidade.html).
- **♿ Acessibilidade completa (WCAG 2.1 AA/AAA + eMAG):** tamanho do texto (`100%`–`150%`), Alto Contraste AAA, paleta Daltonismo (Okabe-Ito + `● ▲ ■`), Leitura Facilitada (*Atkinson Hyperlegible*), Botões Grandes, Reduzir Animações, leitura em voz alta (`Alt+O`), **VLibras (Gov.br)** e aviso de **rampa/elevador PCD**.

---

## 📁 Estrutura do projeto

```text
circular-ufrpe/
├── package.json                       # Scripts npm (o servidor Node continua sem dependências em runtime)
├── lib/core.mjs                       # ⭐ Núcleo único da API: regras, validação, anti-abuso (usado pelos 2 backends)
├── lib/mailer.mjs                     # Envio opcional do código de verificação (Resend via fetch)
├── lib/backoffice.mjs                 # Parceiros/vouchers e moderação do painel admin
├── lib/backup.mjs                     # Backups diários/manuais e restauração
├── lib/storage.mjs                    # Persistência: SQLite embutido (node:sqlite) com fallback para JSON
├── server.mjs                         # Adaptador Node: HTTP + arquivos estáticos + SSE (/api/stream) + simulador
├── netlify.toml                       # Deploy serverless na Netlify
├── netlify/functions/api.mjs          # Adaptador Netlify Functions + Blobs (escrita condicional por ETag)
├── netlify/functions/backup-daily.mjs # Função agendada: backup diário às 03:00 (Recife)
├── scripts/export-route.mjs           # Copia a rota editada pelo admin para public/shared/ufrpe-route.js
├── .github/workflows/android-apk.yml  # Build automático do .apk no GitHub Actions a cada push
├── android/                           # Projeto Android nativo (Gradle + Kotlin + WebViewAssetLoader)
│   └── app/src/main/kotlin/br/ufrpe/onde/circular/MainActivity.kt
├── public/                            # Frontend PWA completo (sincronizado automaticamente no APK)
│   ├── index.html, manifest.webmanifest, sw.js
│   ├── css/app.css
│   ├── js/app.js                      # Entrada: ordem de carga e boot
│   ├── js/ui/                         # 12 módulos da interface (state, dom, map, render, account, tour, beacon, events…)
│   ├── js/{sync.js, a11y.js}
│   ├── privacidade.html               # Política de Privacidade (LGPD)
│   ├── admin.html · parceiro.html     # Painel admin e validação de vouchers por parceiros
│   ├── vendor/leaflet/                # Leaflet 1.9.4 local (funciona offline e no APK sem CDN)
│   └── shared/{ufrpe-route.js, ufrpe-campus-roads.js, internal-router.js, geo-engine.js, pid.js}
└── tests/                             # 38 testes: geo/ETA, API ponta a ponta, segurança e persistência
```

---

## 🚀 Rodar localmente (Web + Testes)

Requer **Node.js 20+** (recomendado **22.13+** para o SQLite embutido). O servidor roda sem `npm install`:

```bash
npm start
# Abra http://localhost:3456
```

Testes e lint (precisam de `npm install` uma vez):

```bash
npm install
npm test      # 38 testes
npm run lint  # ESLint
```

### Variáveis de ambiente (produção)

| Variável | Para quê |
| --- | --- |
| `ONDE_ADMIN_KEY` | Chave de administrador (senão é gerada em `data/admin.key`) |
| `ONDE_ADMIN_EMAILS` | E-mails que viram admin **depois de confirmados** (`a@ufrpe.br,b@ufrpe.br`) |
| `BREVO_API_KEY` / `ONDE_MAIL_FROM_EMAIL` / `ONDE_MAIL_FROM_NAME` | Envio do código de confirmação pelo [Brevo](https://www.brevo.com): grátis, 300 e-mails/dia, sem domínio próprio (só confirmar o remetente) |
| `RESEND_API_KEY` / `ONDE_MAIL_FROM` | Alternativa: [Resend](https://resend.com), exige domínio próprio. Sem nenhuma das duas chaves, o código só aparece no log do servidor |
| `ONDE_TRUST_PROXY` | `1` para ler o IP real em `X-Forwarded-For` atrás de proxy (Nginx etc.). Já liga sozinho no Render, Railway, Fly.io, Heroku e Koyeb |
| `PORT` | Porta HTTP (padrão `3456`) |
| `ONDE_STORAGE` | `auto` (padrão: SQLite se o Node tiver `node:sqlite`), `sqlite` ou `json` |

### Onde ficam os dados

Com **Node.js 22.13+** o servidor usa o SQLite embutido do Node, sem dependências, em `data/live-state.db`. As gravações são incrementais e transacionais (WAL). Se já existir um `data/live-state.json` antigo, ele é importado na primeira execução e renomeado para `live-state.migrated.json`. Para consultar:

```bash
sqlite3 data/live-state.db "select email, nickname, verified, xp from accounts order by xp desc limit 10"
```

Em Node 20 (sem `node:sqlite`) o servidor continua funcionando com o arquivo JSON.

### Acesso Administrador (editar paradas)
- **Local:** copie a chave gerada em `data/admin.key` → abra **👤 Entrar → `🔐 Acesso Administrativo (equipe Onde?)`** → cole a chave e clique em **Entrar Admin**.
- **Produção:** defina `ONDE_ADMIN_EMAILS="email1@ufrpe.br,email2@ufrpe.br"` e/ou `ONDE_ADMIN_KEY="sua-chave-secreta"`.
- **Rota editada:** fica salva em `data/live-state.json` (Node) ou no Netlify Blobs. Para embutir no APK/modo offline, rode `npm run export-route` e faça commit de `public/shared/ufrpe-route.js`.

---

## 📱 Gerar o aplicativo Android (`.apk`)

### 1. Compilar localmente (JDK 21 + Android SDK 35)
```bash
cd android
./gradlew assembleDebug    # Windows: .\gradlew.bat assembleDebug
```
O Gradle sincroniza automaticamente toda a pasta `public/` para dentro do APK e gera `android/app/build/outputs/apk/debug/app-debug.apk`.

### 2. Compilar automaticamente na nuvem (GitHub Actions)
A cada push na `main` (e em cada Pull Request), o workflow `.github/workflows/android-apk.yml` roda lint + testes e gera o artefato **`onde-circular-ufrpe-apk-debug`** na aba **Actions**.

**APK assinado (release):** crie uma keystore uma única vez e cadastre em *Settings → Secrets and variables → Actions*:

```bash
keytool -genkeypair -v -keystore onde-release.jks -alias onde -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 onde-release.jks   # copie a saída para o secret ONDE_KEYSTORE_BASE64
```

Secrets: `ONDE_KEYSTORE_BASE64`, `ONDE_KEYSTORE_PASSWORD`, `ONDE_KEY_ALIAS` (ex.: `onde`) e `ONDE_KEY_PASSWORD`. Com eles, o CI publica também **`onde-circular-ufrpe-apk-release`**, que só aceita servidores HTTPS. Guarde a keystore fora do Git: sem ela não dá para atualizar o app instalado.

### 3. Conectar o APK ao servidor ao vivo do campus
No aplicativo instalado no Android, abra **`☰ → 🌐 Servidor ao vivo (para app Android / rede)`** e informe a URL HTTPS do seu servidor hospedado (Render/Netlify). O IP local por HTTP (ex.: `http://192.168.0.10:3456`) só funciona no APK **debug**.
