# gateway-webhooks-br

Transforma o webhook de cada gateway de pagamento brasileiro em **um formato único de venda**, com valor em centavos, status padronizado, forma de pagamento, taxa (quando o aviso informa) e UTMs. Código puro: sem banco, sem rede e sem dependências. Extraído de um painel de tráfego pago que roda em produção.

*English: normalizes webhooks from Brazilian payment gateways (Hotmart, Kiwify, Ticto, Hubla, Kirvano, Cakto, Perfect Pay, XPag) plus Stripe and Digistore24 into a single sale shape with UTMs. Pure TypeScript, zero dependencies.*

## Gateways

Hotmart, Kiwify, Ticto, Hubla, Kirvano, Cakto, Perfect Pay, XPag, Stripe, Digistore24 e um formato genérico.

## Uso

```ts
import { getGateway } from "gateway-webhooks-br";

// body = JSON recebido no seu endpoint de webhook
const venda = getGateway("hotmart")!.parse(body);
if (venda) {
  venda.status;      // "APROVADA" | "PENDENTE" | "REEMBOLSADA" | "CHARGEBACK" | "RECUSADA"
  venda.amountCents; // valor em centavos
  venda.utm;         // { source, medium, campaign, content, term, src }
}
```

`parse` devolve `null` quando o aviso não é uma venda (carrinho abandonado, evento sem id). Cakto também expõe `parseMany`, porque um aviso pode trazer várias vendas.

`metaOrigin(venda.utm)` extrai os ids de campanha, conjunto e anúncio da Meta, se você usa `utm_campaign`, `utm_medium` e `utm_content` com ids.

## Aviso

Os formatos seguem a documentação pública de cada plataforma, e elas mudam campos sem avisar. Confirme cada gateway com uma venda de teste antes de confiar. Correções e novos gateways são bem-vindos: abra um PR com um exemplo de payload (sem dados pessoais reais) e um teste.

## Desenvolvimento

```
npm install
npm test
npm run build
```

## Licença

MIT
