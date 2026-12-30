# Easy Control

Atalhos do Easy Control no chat do Claude. Digite `/easy` na caixa de mensagem e escolha uma opção.

| Atalho | O que faz | Conector |
| --- | --- | --- |
| `/easy-whatsapp` | Envia um WhatsApp para um lead ou qualquer número | Easy Control Envio |
| `/easy-email` | Envia um e-mail para um lead ou qualquer endereço | Easy Control Envio |
| `/easy-resumo` | Resumo do dia: pendências, reuniões e números | Easy Control |
| `/easy-lead` | Tudo sobre um lead | Easy Control |
| `/easy-fila` | Fila de aprovação e preparo da decisão | Easy Control |
| `/easy-pipeline` | Pipeline e mudança de etapa | Easy Control |
| `/easy-conversas` | As conversas do WhatsApp e do e-mail: quem recebeu, leu e respondeu | Easy Control |
| `/easy-agenda` | Reuniões e tarefas | Easy Control |

## Instalar

1. No computador, abra https://claude.ai/customize/plugins, escolha **Add > Upload plugin** e envie o `easy-control.zip`.
2. Abra o plugin e conecte os dois itens em **Connectors**, com o login do Easy Control (CEO ou CTO).
3. Deixe `enviar_whatsapp` e `enviar_email` pedindo aprovação.

## Dados

Os atalhos usam só os dois conectores do Easy Control, com o acesso de quem fez login. Os envios saem pelas contas da empresa e ficam registrados no Easy Control. O plugin não guarda nada nem contém senha.

## Gerar o arquivo

Na pasta `docs/claude-plugin`: `zip -r easy-control.zip easy-control`. Suba a `version` do `plugin.json` a cada mudança.
