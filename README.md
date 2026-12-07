# 🚌 Onde? — Circular UFRPE (Campus Dois Irmãos)

![Onde? — Circular UFRPE](public/img/onde-hero-ufrpe.jpg)

Aplicação web instalável (**PWA**) de rastreamento colaborativo (*crowdsourcing* sem hardware embarcado) para o ônibus **Circular da UFRPE — Campus Dois Irmãos (Recife/PE)** — batizada de **"Onde?"** em referência à pergunta mais enviada pelos estudantes nos grupos de WhatsApp da Rural.

Construída com metodologia baseada em evidências (**REA — Reverse Engineer Anything** sobre referências reais de campi + boas práticas open-source do `TMAn1An/bustracker`) para substituir o *"onde?"* manual no grupo do WhatsApp por um mapa vivo alimentado pelos próprios estudantes.

---

## ✨ Funcionalidades principais

- **Traçado 100% interno do Campus Dois Irmãos (Leaflet + OpenStreetMap + grafo viário offline da UFRPE):**
  - **☀️ Rota Diurna (`07:00–19:00` · 10 paradas · ~4,66 km):** inclui **1. Departamento de Zootecnia** até **10. Prefeitura do Campus**, passando reto pela Praça do CEGOE, alinhado à Rua Manuel de Medeiros no trecho Biblioteca Central → Agricultora → Veterinária, fazendo o contorno completo atrás do Departamento de Pesca e retornando pela Rua Esperança → Transrural → oeste do DLCH → estacionamento P → CENAPESQ → CEGOE → Zootecnia.
  - **🌙 Rota Noturna (`19:00–22:30` · 8 paradas · ~3,20 km):** alternância automática às **19:00** (horário de Recife), removendo Zootecnia e Pesca (exibidos com marcador `🔒` fechado) e mantendo **Prefeitura do Campus**.
- **Espera real de ~10 minutos nas paradas & animação delimitada:**
  - Relatos **"🅿️ Parado no ponto (~10 min)"** ancoram o ônibus estaticamente na parada (com selo **`P`** e **sem pulso**), evitando falsa sensação de movimento.
  - O pulso suave e contido só aparece quando o Circular está **em deslocamento**.
  - O GPS voluntário tolera até **12 min parado em uma parada** antes de pausar a transmissão (e `5 min` fora de parada).
- **Editor interativo de paradas (`✏️ Editar paradas`):** permite ajustar nomes, posições, ordem e paradas exclusivas do turno diurno direto no mapa, recalculando o trajeto pelo grafo interno do campus.
- **Modo Linha Rápida (4G fraco):** visão esquemática ultraleve para quando o sinal oscila no campus.
- **Radar `"Onde?"`:** quem está esperando sinaliza sua parada e todo o campus vê quantos colegas aguardam em cada ponto.
- **Avistamento em 1 toque (`"Vi o Circular!"`) + Confirmação (`"+1 Também vi"`):** eleva a confiança da estimativa conforme mais estudantes confirmam.
- **Modo `"Estou no Circular"` (Beacon GPS voluntário):** validação anti-spoofing (precisão GPS, distância máxima da rota, velocidade real, detecção de espera em parada e consenso entre colaboradores).
- **Avisos operacionais e ponte para WhatsApp:** alertas rápidos (*Quebrou*, *Via bloqueada*, *Sem circular*, *Voltou a rodar*) e compartilhamento formatado para o grupo da Rural.
- **Olheiros da Rural (Gamificação sem senha):** apelido local, XP, níveis e ranking semanal.
- **♿ Acessibilidade completa (WCAG 2.1 AA/AAA + eMAG):**
  - Painel **♿ Acessibilidade** (`Alt+A`): tamanho da fonte (`100%`–`150%`), Alto Contraste AAA (claro/escuro), paleta para daltonismo (Okabe-Ito + símbolos `● ▲ ■`), Leitura Facilitada (*Atkinson Hyperlegible*), Botões Grandes, Reduzir Animações e **VLibras (Gov.br)** sob demanda.
  - **Voz (`pt-BR`):** botão **🔊 Ouvir status** (`Alt+O`) e anúncio automático quando o Circular estiver chegando.
  - **Acessibilidade física do ônibus:** relato em 1 toque da **rampa/elevador PCD** (`♿ Rampa OK` / `⚠️ Rampa indisponível`).
  - **Teclado e leitores de tela:** *skip links*, foco preso em modais, atalhos (`Alt+A`, `Alt+O`, `Alt+1`, `Alt+2`, `Esc`) e regiões `aria-live`.
- **Modo Simulação (`▶ Simular`):** demonstra o ônibus alternando entre paradas com espera e deslocamento pelo campus.

---

## 📁 Estrutura do código-fonte

```text
circular-ufrpe/
├── package.json                       # Scripts npm (zero dependências externas)
├── server.mjs                         # Servidor HTTP + API REST + SSE (/api/stream) + persistência JSON
├── netlify.toml                       # Configuração pronta para deploy na Netlify
├── netlify/
│   └── functions/
│       └── api.mjs                    # Backend serverless alternativo (Netlify Functions + Blobs)
├── public/
│   ├── index.html                     # Estrutura HTML5 semântica, acessível e modais do PWA
│   ├── manifest.webmanifest           # Manifesto PWA (instalável no celular)
│   ├── sw.js                          # Service Worker (cache offline e fallback)
│   ├── icons/
│   │   └── icon.svg                   # Ícone vetorial do app
│   ├── css/
│   │   └── app.css                    # Estilos completos, temas claro/escuro, alto contraste e daltonismo
│   ├── js/
│   │   ├── app.js                     # Controlador principal da UI, mapa Leaflet e editor de paradas
│   │   ├── sync.js                    # Cliente SSE/polling + fallback offline (localStorage/BroadcastChannel)
│   │   └── a11y.js                    # Preferências de acessibilidade, síntese de voz (TTS) e VLibras
│   └── shared/                        # Módulos isomórficos (usados no backend e no navegador)
│       ├── ufrpe-route.js             # Paradas oficiais (10 diurnas / 8 noturnas), polylines e horários
│       ├── ufrpe-campus-roads.js      # Grafo viário interno da UFRPE (469 nós, sentidos únicos e contornos)
│       ├── internal-router.js         # Roteador Dijkstra offline sobre o grafo interno da UFRPE
│       └── geo-engine.js              # Projeção em rota, anti-spoofing GPS, espera de 10 min e ETAs
└── tests/
    └── geo-and-api.test.mjs           # Suíte de testes unitários e end-to-end da API (node:test)
```

---

## 🚀 Como rodar localmente

Requer apenas **Node.js 20+** (nenhum `npm install` necessário para rodar localmente!):

```bash
npm start
```

Abra no navegador: **http://localhost:3456**

### Rodar os testes automatizados

```bash
npm test
```

### Testar no celular com a equipe (Wi-Fi ou link HTTPS temporário)
1. Rode `npm start`.
2. Na mesma rede Wi-Fi, acesse `http://<SEU-IP-LOCAL>:3456`.
3. Para enviar um link **HTTPS** temporário no WhatsApp (necessário para testar o GPS real do celular):
   ```bash
   npx cloudflared tunnel --url http://localhost:3456
   ```

---

## 🤝 Compartilhando com a equipe via Git / GitHub

Dentro da pasta `circular-ufrpe/`:

```bash
git init
git add .
git commit -m "feat: Circular Rural UFRPE MVP acessível com rota interna e turno diurno/noturno"
git branch -M main
git remote add origin https://github.com/<SUA-ORG-OU-USUARIO>/circular-rural-ufrpe.git
git push -u origin main
```

---

## ☁️ Deploy gratuito para teste piloto

1. **Render / Railway / Fly.io (com SSE em tempo real):**
   - Conecte o repositório Git e configure o Start Command como `node server.mjs` (o servidor lê automaticamente `process.env.PORT`).
2. **Netlify (Serverless + Netlify Blobs):**
   - Já inclui `netlify.toml` e `netlify/functions/api.mjs`. Instale `@netlify/blobs` (`npm install @netlify/blobs`) e faça deploy pelo painel ou CLI da Netlify.
