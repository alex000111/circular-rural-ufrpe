# 🚌 Onde? — Circular UFRPE (Campus Dois Irmãos)

Aplicação web instalável (**PWA**) e aplicativo **Android nativo (`.apk`)** de rastreamento colaborativo (*crowdsourcing* sem hardware embarcado) para o ônibus **Circular da UFRPE — Campus Dois Irmãos (Recife/PE)**, com identidade oficial da **UFRPE** (**Azul `#1b2d4f`**, **Amarelo Ouro `#f9b233`** e **Vermelho `#b61823`**).

---

## ✨ Funcionalidades principais

- **Interface minimalista mobile-first (Android / iOS):** cabeçalho fino de 1 linha (`56 px`), controles flutuantes sobre o mapa, menu compacto `☰`, barra fixa no polegar para as 3 ações principais (`Onde?`, `Vi o Circular!`, `Estou nele`) e zero estouro lateral.
- **Traçado 100% interno do Campus Dois Irmãos (grafo viário offline da UFRPE):**
  - **☀️ Rota Diurna (`07:00–19:00` · 10 paradas · ~4,7 km):** Zootecnia → CEGOE → reta da Praça do CEGOE → Física e Matemática → Reitoria → Biblioteca Central → Agricultora → Veterinária → Biblioteca Setorial → contorno completo atrás da Pesca → CEAGRI II → Prefeitura do Campus → Rua Esperança → Transrural → oeste do DLCH → estacionamento P → CENAPESQ → CEGOE → Zootecnia.
  - **🌙 Rota Noturna (`19:00–22:30` · 8 paradas · ~3,2 km):** alternância automática às **19:00** (horário de Recife), removendo Zootecnia e Pesca (`🔒` fechados) e mantendo **Prefeitura do Campus**.
- **Espera real de ~10 min + Engenharia inspirada em Uber, Waze e Google Maps (*clean-room*):**
  - **Uber:** **Filtro de Kalman 1D** no GPS, **deslize suave na curva** quando em movimento (mantendo o ícone **100% estático com selo `P`** nas esperas de ~10 min) e **faixa de ETA realista (`X–Y min`)**.
  - **Waze:** validação bilateral (**`👍 Está lá`** / **`💨 Já saiu`**) com decaimento por meia-vida, ***Trust Score* silencioso** anti-trollagem e **card contextual por proximidade (`≤ 120 m`)**.
  - **Google Maps:** **padrão histórico por faixa de 30 min** (transparente no *cold start*), **feedback pós-viagem em 1 toque** (lotação + rampa PCD) e **GPS adaptativo com economia de bateria** (`6 s` em movimento → `20 s` parado na parada → `25 s` em bateria baixa).
- **🧭 Modo Tour Guiado (6 passos com *spotlight*):** abre automaticamente na primeira abertura e pode ser revisto no menu `☰`.
- **🎓 Portal do Estudante (Login opcional, Score & Via de Mão Dupla):**
  - Login 100% opcional (`scrypt` + *salt*), **pareamento automático de nome com e-mail `@ufrpe.br`** e **filtro rigoroso anti-baixo-calão / anti-nomes esdrúxulos** (no navegador e no servidor).
  - Painel **⭐ Meu Score** (saldo gastável separado do XP vitalício) e loja **🎁 Trocar Pontos** com selos ativos na hora e **vouchers verificáveis (`ONDE-UFRPE-XXXX-XXXX`)** para parceiros/extensão na UFRPE.
- **🛡️ Editor de Paradas restrito a Administradores:** oculto para alunos e protegido no servidor com `403 Forbidden`. A chave local é gerada automaticamente em `data/admin.key` (fora do Git); em produção, configure `ONDE_ADMIN_KEY` e/ou `ONDE_ADMIN_EMAILS`.
- **♿ Acessibilidade completa (WCAG 2.1 AA/AAA + eMAG):** tamanho do texto (`100%`–`150%`), Alto Contraste AAA, paleta Daltonismo (Okabe-Ito + `● ▲ ■`), Leitura Facilitada (*Atkinson Hyperlegible*), Botões Grandes, Reduzir Animações, leitura em voz alta (`Alt+O`), **VLibras (Gov.br)** e aviso de **rampa/elevador PCD**.

---

## 📁 Estrutura do projeto

```text
circular-ufrpe/
├── package.json                       # Scripts npm (zero dependências externas no servidor Node)
├── server.mjs                         # Servidor HTTP + API REST + SSE (/api/stream) + Auth/Admin
├── netlify.toml                       # Deploy serverless na Netlify
├── netlify/functions/api.mjs          # Adaptador Netlify Functions + Blobs
├── .github/workflows/android-apk.yml  # Build automático do .apk no GitHub Actions a cada push
├── android/                           # Projeto Android nativo (Gradle + Kotlin + WebViewAssetLoader)
│   └── app/src/main/kotlin/br/ufrpe/onde/circular/MainActivity.kt
├── public/                            # Frontend PWA completo (sincronizado automaticamente no APK)
│   ├── index.html, manifest.webmanifest, sw.js
│   ├── css/app.css
│   ├── js/{app.js, sync.js, a11y.js}
│   └── shared/{ufrpe-route.js, ufrpe-campus-roads.js, internal-router.js, geo-engine.js}
└── tests/geo-and-api.test.mjs         # Suíte automatizada (9 testes unitários e end-to-end)
```

---

## 🚀 Rodar localmente (Web + Testes)

Requer **Node.js 20+** (nenhum `npm install` necessário):

```bash
npm start
# Abra http://localhost:3456
```

Rodar testes automatizados:

```bash
npm test
```

### Acesso Administrador (editar paradas)
- **Local:** copie a chave gerada em `data/admin.key` → abra **👤 Entrar → `🔐 Acesso Administrativo (equipe Onde?)`** → cole a chave e clique em **Entrar Admin**.
- **Produção:** defina `ONDE_ADMIN_EMAILS="email1@ufrpe.br,email2@ufrpe.br"` e/ou `ONDE_ADMIN_KEY="sua-chave-secreta"`.

---

## 📱 Gerar o aplicativo Android (`.apk`)

### 1. Compilar localmente (JDK 21 + Android SDK 35)
```bash
cd android
./gradlew assembleDebug    # Windows: .\gradlew.bat assembleDebug
```
O Gradle sincroniza automaticamente toda a pasta `public/` para dentro do APK e gera `android/app/build/outputs/apk/debug/app-debug.apk`.

### 2. Compilar automaticamente na nuvem (GitHub Actions)
A cada push na branch `main`, o workflow `.github/workflows/android-apk.yml` roda os testes e disponibiliza o artefato **`onde-circular-ufrpe-apk`** na aba **Actions** do GitHub para download direto.

### 3. Conectar o APK ao servidor ao vivo do campus
No aplicativo instalado no Android, abra **`☰ → 🌐 Servidor ao vivo (para app Android / rede)`** e informe a URL HTTPS do seu servidor hospedado (Render/Netlify) ou o IP local na mesma rede Wi-Fi (ex.: `http://192.168.0.10:3456`).
