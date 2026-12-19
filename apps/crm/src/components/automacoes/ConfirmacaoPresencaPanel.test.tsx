import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmProvider } from "@/components/ui";
import {
  PRESENCA_CONFIG_PADRAO,
  RESUMO_PRESENCA_VAZIO,
  type PresencaPainel,
} from "@/lib/confirmacao-presenca-shared";

import { ConfirmacaoPresencaPanel } from "./ConfirmacaoPresencaPanel";

const salvar = vi.fn();
const refresh = vi.fn();

vi.mock("@/lib/actions/confirmacao-presenca", () => ({
  salvarConfirmacaoPresenca: (input: unknown) => salvar(input),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const painelBase: PresencaPainel = {
  disponivel: true,
  ativo: false,
  config: PRESENCA_CONFIG_PADRAO,
  resumo: RESUMO_PRESENCA_VAZIO,
  reunioes: [],
  periodoDias: 30,
  erro: null,
};

const renderizar = (painel: PresencaPainel = painelBase) =>
  render(
    <ConfirmProvider>
      <ConfirmacaoPresencaPanel painel={painel} />
    </ConfirmProvider>,
  );

describe("ConfirmacaoPresencaPanel", () => {
  beforeEach(() => {
    salvar.mockReset().mockResolvedValue({ success: true });
    refresh.mockReset();
  });

  it("sem a migration aplicada não mostra nada", () => {
    const { container } = renderizar({ ...painelBase, disponivel: false });
    expect(container).toBeEmptyDOMElement();
  });

  it("linha desligada com config global aparece como DESLIGADO (as duas travas juntas)", () => {
    renderizar({ ...painelBase, ativo: false, config: { ...PRESENCA_CONFIG_PADRAO, modo: "global" } });
    expect(screen.getByRole("heading", { name: "Confirmação de presença da reunião" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Desligado" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled();
  });

  it("modo teste: pede os números e salva só os dígitos", async () => {
    const user = userEvent.setup();
    renderizar();
    await user.click(screen.getByRole("button", { name: "Em teste" }));
    await user.type(screen.getByRole("textbox", { name: /Telefones de teste/ }), "+55 (71) 98888-7777");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(salvar).toHaveBeenCalledWith({
      modo: "teste",
      testadores: ["+55 (71) 98888-7777"],
      teste_acelerado: true,
    });
    expect(refresh).toHaveBeenCalled();
  });

  it("ligar para todos pede confirmação; cancelar não salva nada", async () => {
    const user = userEvent.setup();
    renderizar();
    await user.click(screen.getByRole("button", { name: "Ligado para todos" }));
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Ligar a confirmação de presença para todos?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(salvar).not.toHaveBeenCalled();
  });

  it("mostra o roteiro com a pergunta de certeza antes de remarcar", () => {
    renderizar();
    expect(screen.getByText(/antes de liberarmos o horário, confirme/)).toBeInTheDocument();
    expect(screen.getByText(/O horário anterior foi liberado para outra família/)).toBeInTheDocument();
  });

  it("não tem violações de acessibilidade (axe)", async () => {
    const { container } = renderizar({
      ...painelBase,
      ativo: true,
      config: { modo: "teste", testadores: ["5571988887777"], teste_acelerado: true },
      reunioes: [
        {
          execucaoId: "e1",
          dealId: "d1",
          atleta: "João Silva",
          responsavel: "Maria Souza",
          inicio: "2026-12-21T13:00:00.000Z",
          etapa: "confirmada",
          status: "ativa",
          motivoFim: null,
          teste: true,
        },
      ],
    });
    expect(await axe(container)).toHaveNoViolations();
  });
});
