"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ChevronRight, ChevronLeft, Lock, CheckCircle2, Loader2, ArrowRight, AlertCircle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import logoHorizontal from "@/assets/logo-horizontal.png";
import { Link } from "@/i18n/navigation";
import { toast } from "@/hooks/use-toast";
import { useLanguage } from "@/i18n";
import LanguageSelector from "@/components/LanguageSelector";
import { isValidPhoneNumber } from "react-phone-number-input";

import FormPhoneInput from "@/components/ui/phone-input";
import { CountrySelect } from "@/components/ui/country-select";
import { captureUTMs, getStoredUTMs } from "@/lib/tracking/utm";
import { captureFbclid, fetchClientIp, getMetaMatchSignals } from "@/lib/tracking/meta";
import { getOrCreateSessionId, captureLandingUrl, captureReferrer, getDeviceType } from "@/lib/tracking/session";
import { trackFormStart, trackFormStep, trackFormSubmit, trackFormError } from "@/lib/tracking/events";
import { MSG_NASCIMENTO, idadeEmAnos, limitesSeletorNascimento, validarNascimento } from "@/lib/forms/nascimento";
import { idiomaDoFormulario } from "@/lib/forms/idioma";
import MeshBackground from "@/components/brand/MeshBackground";

/** Campos da API de Conversões do Meta — removíveis do envio se o schema ainda não os tiver. */
const CAMPOS_META_CAPI = ["ip_address", "meta_fbp", "meta_fbc"] as const;

/**
 * Colunas opcionais que o envio descarta se o schema ainda não as tiver (deploy
 * do site antes da migration): o cadastro do lead nunca falha por causa delas.
 * idioma ausente = as mensagens saem em PT, como antes.
 */
const CAMPOS_OPCIONAIS_SCHEMA = [...CAMPOS_META_CAPI, "idioma"] as const;

// supabase é importado dinamicamente dentro do onSubmit para evitar
// que a inicialização do cliente (que exige env vars) quebre o carregamento da página

// Constants for local storage
const FORM_DRAFT_KEY = "bolsa_atleta_form_draft_v2";
const FORM_SUBMISSION_ID_KEY = "bolsa_atleta_submission_id";

const generateSubmissionId = (): string =>
  `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;

// --- Schema ---
const formSchema = z.object({
  // Stage 1
  athleteName: z.string().min(1, "Nome é obrigatório"),
  // T23: obrigatória, formato estrito, nunca no futuro / no ano atual e dentro
  // da faixa absoluta. A coerência com a série fica no superRefine abaixo.
  birthDate: z.string().superRefine((valor, ctx) => {
    const motivo = validarNascimento(valor, "");
    if (motivo) ctx.addIssue({ code: z.ZodIssueCode.custom, message: MSG_NASCIMENTO[motivo] });
  }),
  whatsapp: z
    .string()
    .min(1, "WhatsApp é obrigatório")
    // Bloqueia E.164 quebrado na ORIGEM (ex.: "+28999711222" = DDD sem o 55,
    // que ia para um DDI inexistente — incidente Gustavo Telles 2026-08-23).
    // isValidPhoneNumber usa os metadados do libphonenumber: DDI real + tamanho.
    .refine(isValidPhoneNumber, "Número inválido — confira o DDD e o país da bandeira"),
  schoolYear: z.string().min(1, "Série é obrigatória"),
  currentSchool: z.string().min(1, "Escola é obrigatória"),
  cityState: z.string().min(1, "Cidade/Estado é obrigatório"),
  educationalModel: z.string().min(1, "Modelo educacional é obrigatório"),
  startTiming: z.string().min(1, "Selecione uma opção"),
  projectDirection: z.string().min(1, "Selecione uma opção"),
  investmentRange: z.string().min(1, "Selecione uma faixa"),
  // Stage 2
  position: z.string().min(1, "Posição é obrigatória"),
  clubHistory: z.string().min(1, "Histórico é obrigatório"),
  achievements: z.string().optional(),
  instagram: z.string().optional(),
  videoHighlights: z.string().url("URL inválida").optional().or(z.literal("")),
  academicPerformance: z.string().min(1, "Selecione uma opção"),
  englishLevel: z.string().min(1, "Selecione uma opção"),
  behavioralProfile: z.string().min(1, "Selecione uma opção"),
  youthCommitment: z.string().min(1, "Selecione uma opção"),
  familyDecision: z.string().min(1, "Selecione uma opção"),
  guardianName: z.string().min(1, "Nome é obrigatório"),
  guardianProfession: z.string().min(1, "Profissão é obrigatória"),
  // Segundo responsável: pergunta Sim/Não evita que a família precise
  // explicar uma ausência (separação, falecimento, guarda unilateral) —
  // assunto sensível. "Sim" abre o campo de profissão (obrigatório).
  hasSecondGuardian: z.string().min(1, "Selecione uma opção"),
  // Campos opcionais do classificador v2 (spec §11) — nunca bloqueiam o envio
  guardianProfession2: z.string().optional(),
  guardianName2: z.string().optional(),
  guardianWhatsapp2: z.string().optional(),
  guardianEmail2: z.string().optional(),
  viajouExterior: z.string().optional(), // "sim" | "nao" | "" → boolean|null no payload
  comoConheceu: z.string().optional(),
  guardianWhatsapp: z
    .string()
    .min(1, "Telefone é obrigatório")
    .refine(isValidPhoneNumber, "Número inválido — confira o DDD e o país da bandeira"),
  guardianEmail: z.string().email("E-mail inválido").min(1, "E-mail é obrigatório"),
  // Address — campos condicionais por país (validados via superRefine)
  country: z.string().min(1, "País é obrigatório"),
  addressCep: z.string().optional(),
  addressStreet: z.string().optional(),
  addressNumber: z.string().optional(),
  addressComplement: z.string().optional(),
  addressNeighborhood: z.string().optional(),
  addressCity: z.string().optional(),
  addressState: z.string().optional(),
}).superRefine((data, ctx) => {
  // T23: idade coerente com a série (só quando a data já é válida por si —
  // senão o campo mostraria duas mensagens).
  if (data.schoolYear && validarNascimento(data.birthDate, "") === null) {
    if (validarNascimento(data.birthDate, data.schoolYear) === "incoerente") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["birthDate"], message: MSG_NASCIMENTO.incoerente });
    }
  }
  // Segundo responsável "sim" → mesmos dados do responsável principal
  // (nome, profissão, WhatsApp válido, e-mail válido)
  if (data.hasSecondGuardian === "sim") {
    if (!data.guardianName2?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["guardianName2"], message: "Nome é obrigatório" });
    }
    if (!data.guardianProfession2?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["guardianProfession2"], message: "Profissão é obrigatória" });
    }
    if (!data.guardianWhatsapp2?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["guardianWhatsapp2"], message: "Telefone é obrigatório" });
    } else if (!isValidPhoneNumber(data.guardianWhatsapp2)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["guardianWhatsapp2"], message: "Número inválido — confira o DDD e o país da bandeira" });
    }
    if (!data.guardianEmail2?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["guardianEmail2"], message: "E-mail é obrigatório" });
    } else if (!z.string().email().safeParse(data.guardianEmail2).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["guardianEmail2"], message: "E-mail inválido" });
    }
  }
  // Cidade é obrigatória para todos os países
  if (!data.addressCity?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Cidade é obrigatória",
      path: ["addressCity"],
    });
  }

  // Campos extras obrigatórios apenas para Brasil
  if (data.country === "BR") {
    if (!data.addressCep || !/^\d{5}-\d{3}$/.test(data.addressCep)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "CEP inválido",
        path: ["addressCep"],
      });
    }
    if (!data.addressStreet?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Rua é obrigatória",
        path: ["addressStreet"],
      });
    }
    if (!data.addressNumber?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Número é obrigatório",
        path: ["addressNumber"],
      });
    }
    if (!data.addressNeighborhood?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Bairro é obrigatório",
        path: ["addressNeighborhood"],
      });
    }
    if (!data.addressState?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Estado é obrigatório",
        path: ["addressState"],
      });
    }
  }
});

type FormData = z.infer<typeof formSchema>;

// --- Step definitions ---
// Steps 0-5: Stage 1 (0=intro, 1-5=fields)
// Steps 6-12: Stage 2 (6=intro, 7-12=fields with submit on last)
const STAGE_1_INTRO = 0;
const STAGE_1_START = 1;
const STAGE_1_END = 5;
const STAGE_2_INTRO = 6;
const STAGE_2_START = 7;
const STAGE_2_END = 13;
const TOTAL_FIELD_STEPS = 12; // 5 in stage 1 + 7 in stage 2

const stepFieldsMap: Record<number, (keyof FormData)[]> = {
  1: ["athleteName", "birthDate", "whatsapp", "schoolYear"],
  2: ["currentSchool", "cityState", "educationalModel"],
  3: ["position", "clubHistory", "achievements", "instagram", "videoHighlights"],
  4: ["startTiming"],
  5: ["projectDirection"],
  7: ["academicPerformance", "englishLevel"],
  8: ["behavioralProfile"],
  9: ["youthCommitment"],
  10: ["familyDecision"],
  11: ["investmentRange"],
  12: ["guardianName", "guardianProfession", "guardianWhatsapp", "guardianEmail", "hasSecondGuardian", "guardianName2", "guardianProfession2", "guardianWhatsapp2", "guardianEmail2", "viajouExterior", "comoConheceu"],
  13: ["country", "addressCep", "addressStreet", "addressNumber", "addressComplement", "addressNeighborhood", "addressCity", "addressState"],
};

// Auto-advance steps (single radio)
const autoAdvanceSteps = [4, 5, 8, 9, 10, 11];

const STEP_NAMES: Record<number, string> = {
  0: "intro_stage1", 1: "athlete_info", 2: "school_info", 3: "sport_info",
  4: "start_timing", 5: "project_direction", 6: "intro_stage2",
  7: "academic_info", 8: "behavioral", 9: "commitment", 10: "family_decision",
  11: "investment", 12: "guardian_info", 13: "address",
};

const Forms = () => {
  // SEO handled by generateMetadata in app/[locale]/forms/page.tsx
  const { t, translateError, lang } = useLanguage();
  const [showIntro, setShowIntro] = useState(true);
  const [currentStep, setCurrentStep] = useState(STAGE_1_INTRO);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [isFetchingCep, setIsFetchingCep] = useState(false);
  const [cepError, setCepError] = useState<string | null>(null);
  const submissionIdRef = useRef<string>("");
  const isNavigatingRef = useRef(false);
  const autoAdvanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      athleteName: "", birthDate: "", whatsapp: "", schoolYear: "",
      currentSchool: "", cityState: "", educationalModel: "",
      startTiming: "", projectDirection: "", investmentRange: "",
      position: "", clubHistory: "", achievements: "", instagram: "", videoHighlights: "",
      academicPerformance: "", englishLevel: "",
      behavioralProfile: "", youthCommitment: "", familyDecision: "",
      guardianName: "", guardianProfession: "", hasSecondGuardian: "", guardianProfession2: "",
      guardianName2: "", guardianWhatsapp2: "", guardianEmail2: "",
      viajouExterior: "", comoConheceu: "",
      guardianWhatsapp: "", guardianEmail: "",
      country: "BR",
      addressCep: "", addressStreet: "", addressNumber: "", addressComplement: "",
      addressNeighborhood: "", addressCity: "", addressState: "",
    },
  });

  const { register, handleSubmit, watch, setValue, formState: { errors }, trigger, getValues } = form;
  const allFormValues = watch();

  const formStartedAtRef = useRef<string | null>(null);
  // IP para a API de Conversões: pedido ao abrir o form, aguardado só no envio.
  const clientIpRef = useRef<Promise<string | null> | null>(null);

  // min/max do seletor de nascimento — calculados no navegador (fuso do
  // usuário); no SSR ficam ausentes para não divergir na hidratação.
  const [limitesNascimento, setLimitesNascimento] = useState<{ min: string; max: string } | null>(null);
  useEffect(() => {
    setLimitesNascimento(limitesSeletorNascimento());
  }, []);

  // --- Tracking: captura UTMs, referrer e landing URL ---
  useEffect(() => {
    captureUTMs();
    captureFbclid();
    clientIpRef.current = fetchClientIp();
    captureLandingUrl();
    captureReferrer();
  }, []);

  // --- localStorage draft ---
  useEffect(() => {
    const stored = localStorage.getItem(FORM_SUBMISSION_ID_KEY);
    if (stored) { submissionIdRef.current = stored; }
    else {
      const id = generateSubmissionId();
      submissionIdRef.current = id;
      localStorage.setItem(FORM_SUBMISSION_ID_KEY, id);
    }
    const draft = localStorage.getItem(FORM_DRAFT_KEY);
    if (draft) {
      try {
        const parsed = JSON.parse(draft);
        Object.keys(parsed).forEach((k) => {
          const key = k as keyof FormData;
          if (parsed[key]) setValue(key, parsed[key]);
        });
      } catch (e) {
        console.error("[Forms] Erro ao restaurar rascunho:", e);
      }
    }
  }, [setValue]);

  useEffect(() => {
    const t = setTimeout(() => {
      const data = getValues();
      const has = Object.values(data).some(v => v !== "" && v !== undefined);
      if (has && !isComplete) localStorage.setItem(FORM_DRAFT_KEY, JSON.stringify(data));
    }, 1000);
    return () => clearTimeout(t);
  }, [allFormValues, isComplete, getValues]);

  const clearDraft = useCallback(() => {
    localStorage.removeItem(FORM_DRAFT_KEY);
    localStorage.removeItem(FORM_SUBMISSION_ID_KEY);
  }, []);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current) {
        clearTimeout(autoAdvanceTimerRef.current);
      }
    };
  }, []);

  // --- CEP lookup ---

  // --- CEP lookup com fallback automático ---
  const fetchAddressByCep = useCallback(async (cep: string) => {
    const cleanCep = cep.replace(/\D/g, "");
    if (cleanCep.length !== 8) return;

    setIsFetchingCep(true);
    setCepError(null);

    // Função para tentar ViaCEP
    const tryViaCep = async (cleanCep: string) => {
      try {
        const response = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`, {
          signal: AbortSignal.timeout(5000), // 5s timeout
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();

        if (data.erro) {
          throw new Error("CEP não encontrado");
        }

        return {
          logradouro: data.logradouro || "",
          bairro: data.bairro || "",
          localidade: data.localidade || "",
          uf: data.uf || "",
        };
      } catch (error) {
        console.warn("[ViaCEP] Falhou:", error);
        throw error;
      }
    };

    // Função para tentar BrasilAPI (fallback)
    const tryBrasilApi = async (cleanCep: string) => {
      try {
        const response = await fetch(`https://brasilapi.com.br/api/cep/v2/${cleanCep}`, {
          signal: AbortSignal.timeout(5000), // 5s timeout
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();

        return {
          logradouro: data.street || "",
          bairro: data.neighborhood || "",
          localidade: data.city || "",
          uf: data.state || "",
        };
      } catch (error) {
        console.warn("[BrasilAPI] Falhou:", error);
        throw error;
      }
    };

    try {
      let addressData = null;

      // 1. Tenta ViaCEP primeiro
      try {
        addressData = await tryViaCep(cleanCep);
        console.log("[CEP] Sucesso via ViaCEP");
      } catch (error) {
        // 2. Se ViaCEP falhar, tenta BrasilAPI
        console.log("[CEP] ViaCEP falhou, tentando BrasilAPI...");
        addressData = await tryBrasilApi(cleanCep);
        console.log("[CEP] Sucesso via BrasilAPI");
      }

      if (!addressData) {
        setCepError("CEP não encontrado");
        return;
      }

      // Preencher campos
      setValue("addressStreet", addressData.logradouro, { shouldValidate: true });
      setValue("addressNeighborhood", addressData.bairro, { shouldValidate: true });
      setValue("addressCity", addressData.localidade, { shouldValidate: true });
      setValue("addressState", addressData.uf, { shouldValidate: true });

      // Focus no campo número
      setTimeout(() => {
        const numInput = document.getElementsByName("addressNumber")[0] as HTMLInputElement;
        if (numInput) numInput.focus();
      }, 100);

    } catch (error) {
      setCepError("Serviço de CEP temporariamente indisponível");
      console.error("[CEP] Todas as APIs falharam:", error);
    } finally {
      setIsFetchingCep(false);
    }
  }, [setValue]);

  // --- Navigation ---
  const validateStep = async (step: number): Promise<boolean> => {
    const fields = stepFieldsMap[step];
    if (!fields || fields.length === 0) return true;

    const currentCountry = getValues("country");
    const isBrazil = currentCountry === "BR";

    const results = await Promise.all(fields.filter(f => {
      // Campos sempre opcionais
      if (f === "achievements" || f === "instagram" || f === "addressComplement") return false;
      if (f === "viajouExterior" || f === "comoConheceu") return false;
      // Dados do 2º responsável só são exigidos quando a família marcou "sim"
      if (f === "guardianName2" || f === "guardianProfession2" || f === "guardianWhatsapp2" || f === "guardianEmail2") {
        return getValues("hasSecondGuardian") === "sim";
      }
      // Campos opcionais para não-brasileiros (superRefine valida conforme país)
      if (!isBrazil && (f === "addressCep" || f === "addressStreet" || f === "addressNumber" || f === "addressNeighborhood" || f === "addressState")) return false;
      return true;
    }).map(f => trigger(f as keyof FormData)));
    return results.every(Boolean);
  };

  const nextStep = async () => {
    if (isNavigatingRef.current) return;
    if (currentStep >= STAGE_2_END) return;
    isNavigatingRef.current = true;

    try {
      // Validate current step fields
      if (stepFieldsMap[currentStep]) {
        const valid = await validateStep(currentStep);
        if (!valid) {
          isNavigatingRef.current = false;
          return;
        }
      }
      setDirection("forward");
      const nextStepNum = currentStep + 1;
      setCurrentStep(prev => prev + 1);

      // Track step completion + form start
      if (currentStep === STAGE_1_INTRO || currentStep === STAGE_2_INTRO) {
        if (currentStep === STAGE_1_INTRO) {
          formStartedAtRef.current = new Date().toISOString();
          trackFormStart(getOrCreateSessionId());
        }
      } else {
        trackFormStep(currentStep, STEP_NAMES[currentStep] || `step_${currentStep}`);
      }
    } finally {
      setTimeout(() => { isNavigatingRef.current = false; }, 300);
    }
  };

  const prevStep = () => {
    if (isNavigatingRef.current) return;
    if (currentStep <= STAGE_1_START) return;
    isNavigatingRef.current = true;

    setDirection("back");
    setCurrentStep(prev => prev - 1);

    setTimeout(() => { isNavigatingRef.current = false; }, 300);
  };

  // --- Submit ---
  const onSubmit = async (data: FormData) => {
    setIsSubmitting(true);
    setSubmissionError(null);
    try {
      const birthDateValue = data.birthDate?.trim() || null;
      // Sinais da API de Conversões do Meta (fail-soft: nunca bloqueia o envio).
      // O IP foi pedido na abertura do formulário — aqui já está resolvido.
      const clientIp = await (clientIpRef.current ?? fetchClientIp());
      const sinaisMeta = getMetaMatchSignals();

      const computedAge = birthDateValue ? idadeEmAnos(birthDateValue) : null;

      const submissionData = {
        submission_id: submissionIdRef.current,
        // Reenvio de lead excluído no Engine (soft delete) REVIVE o cadastro:
        // o upsert em email+athlete_name zera o deleted_at junto com os
        // demais campos — senão a nova submissão ficaria invisível.
        deleted_at: null,
        email: data.guardianEmail.trim(),
        athlete_name: data.athleteName.trim(),
        birth_date: birthDateValue,
        age: computedAge,
        athlete_whatsapp: data.whatsapp.trim(),
        school_year: data.schoolYear.trim(),
        current_school: data.currentSchool.trim(),
        school_city_state: data.cityState.trim(),
        education_model: data.educationalModel,
        start_timing: data.startTiming,
        project_direction: data.projectDirection,
        investment_range: data.investmentRange,
        position: data.position.trim(),
        club_history: data.clubHistory.trim(),
        achievements: data.achievements?.trim() || null,
        instagram: data.instagram?.trim() || null,
        video_highlights: data.videoHighlights?.trim() || null,
        academic_performance: data.academicPerformance,
        english_level: data.englishLevel,
        behavioral_profile: data.behavioralProfile,
        youth_commitment: data.youthCommitment,
        family_decision_structure: data.familyDecision,
        guardian_name: data.guardianName.trim(),
        guardian_email: data.guardianEmail.trim(),
        guardian_whatsapp: data.guardianWhatsapp.trim() || data.whatsapp.trim(),
        guardian_profession: data.guardianProfession.trim(),
        // Campos opcionais do classificador v2 (spec §11)
        guardian_profession_2: data.guardianProfession2?.trim() || null,
        guardian_name_2: data.guardianName2?.trim() || null,
        guardian_whatsapp_2: data.guardianWhatsapp2?.trim() || null,
        guardian_email_2: data.guardianEmail2?.trim() || null,
        viajou_exterior:
          data.viajouExterior === "sim" ? true : data.viajouExterior === "nao" ? false : null,
        como_conheceu: data.comoConheceu || null,
        address_country: data.country || "BR",
        // Idioma ATIVO no envio (rota /en/forms, /es/forms ou raiz) — escolhe o
        // idioma das mensagens automáticas. Nunca a landing_url (1ª página).
        idioma: idiomaDoFormulario(lang),
        address_cep: data.addressCep?.trim() || null,
        address_street: data.addressStreet?.trim() || null,
        address_number: data.addressNumber?.trim() || null,
        address_complement: data.addressComplement?.trim() || null,
        address_neighborhood: data.addressNeighborhood?.trim() || null,
        address_city: data.addressCity?.trim() || null,
        address_state: data.addressState?.trim() || null,
        notes: `whatsapp_stage1: ${data.whatsapp}`,
        user_agent: typeof navigator !== "undefined" ? navigator.userAgent || null : null,
        // --- Tracking & Attribution ---
        utm_source: getStoredUTMs().utm_source,
        utm_medium: getStoredUTMs().utm_medium,
        utm_campaign: getStoredUTMs().utm_campaign,
        utm_content: getStoredUTMs().utm_content,
        utm_term: getStoredUTMs().utm_term,
        utm_id: getStoredUTMs().utm_id,
        referrer_url: typeof sessionStorage !== "undefined" ? sessionStorage.getItem("bau_referrer") || null : null,
        landing_url: typeof sessionStorage !== "undefined" ? sessionStorage.getItem("bau_landing_url") || null : null,
        session_id: getOrCreateSessionId() || null,
        cta_source: typeof sessionStorage !== "undefined" ? sessionStorage.getItem("bau_cta_source") || null : null,
        device_type: getDeviceType(),
        form_started_at: formStartedAtRef.current,
        // --- API de Conversões do Meta (evento LeadQualificado, CF meta-capi) ---
        ip_address: clientIp,
        meta_fbp: sinaisMeta.meta_fbp,
        meta_fbc: sinaisMeta.meta_fbc,
      };

      // Usa fetch direta para garantir controle total dos headers.
      // A cadeia createClient → fetchWithAuth → new Headers() tem um bug
      // de timing que impede o Content-Profile de chegar na requisição.
      // Fetch direta é explícita, rastreável no Network tab e sempre correta.
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      const schema = process.env.NEXT_PUBLIC_SUPABASE_SCHEMA ?? 'public';

      const requestHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        'apikey': anonKey,
        'Authorization': `Bearer ${anonKey}`,
        'Prefer': 'return=minimal,resolution=merge-duplicates',
      };

      // Header de schema para PostgREST rotear para uat/dev (não necessário em PRD)
      if (schema !== 'public') {
        requestHeaders['Content-Profile'] = schema;
      }

      const enviar = (corpo: Record<string, unknown>) =>
        fetch(`${supabaseUrl}/rest/v1/form_submissions?on_conflict=email%2Cathlete_name`, {
          method: 'POST',
          headers: requestHeaders,
          body: JSON.stringify(corpo),
        });

      let res = await enviar(submissionData);

      // Coluna opcional ainda inexistente no schema (deploy do site antes da
      // migration): reenvia SEM as colunas opcionais (sinais da CAPI, idioma) —
      // o cadastro do lead nunca pode falhar por causa delas.
      if (!res.ok && res.status === 400) {
        const corpoErro = await res.clone().text();
        if (corpoErro.includes('PGRST204') && CAMPOS_OPCIONAIS_SCHEMA.some((c) => corpoErro.includes(c))) {
          console.warn('[Form] Colunas opcionais ausentes no schema — reenviando sem elas');
          const semOpcionais: Record<string, unknown> = { ...submissionData };
          for (const c of CAMPOS_OPCIONAIS_SCHEMA) delete semOpcionais[c];
          res = await enviar(semOpcionais);
        }
      }

      if (!res.ok) {
        const raw = await res.text();
        console.error('[Form] Supabase error:', res.status, raw);
        let parsed: { message?: string; details?: string } = {};
        try { parsed = JSON.parse(raw); } catch { /* mantém parsed vazio */ }
        throw new Error(parsed.message ?? `Erro ${res.status}: ${parsed.details ?? 'falha no envio'}`);
      }

      clearDraft();
      setIsComplete(true);
      trackFormSubmit(submissionIdRef.current);
      trackFormStep(currentStep, STEP_NAMES[currentStep] || "address");
      toast({ title: t("form.toast.title"), description: t("form.toast.description") });
    } catch (err) {
      console.error("[Form] Unexpected error:", err);
      trackFormError(currentStep, err instanceof Error ? err.message : "unknown");
      if (err instanceof Error) {
        setSubmissionError(err.message);
      } else {
        setSubmissionError("Erro ao processar envio.");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditResponse = () => {
    const newId = generateSubmissionId();
    submissionIdRef.current = newId;
    localStorage.setItem(FORM_SUBMISSION_ID_KEY, newId);
    const currentData = getValues();
    localStorage.setItem(FORM_DRAFT_KEY, JSON.stringify(currentData));
    if (autoAdvanceTimerRef.current) {
      clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
    isNavigatingRef.current = false;
    setIsComplete(false);
    setSubmissionError(null);
    setCurrentStep(STAGE_1_START);
    setShowIntro(false);
    setDirection("forward");
  };

  // --- Progress ---
  const getProgress = () => {
    let completed = 0;
    if (currentStep >= STAGE_1_START && currentStep <= STAGE_1_END) {
      completed = currentStep - STAGE_1_START;
    } else if (currentStep >= STAGE_2_START) {
      completed = 5 + (currentStep - STAGE_2_START);
    } else if (currentStep === STAGE_2_INTRO) {
      completed = 5;
    }

    // Ensure final step reaches 100%
    if (currentStep === STAGE_2_END) return 100;
    return (completed / TOTAL_FIELD_STEPS) * 100;
  };

  const getCurrentStage = () => currentStep <= STAGE_1_END ? 1 : 2;

  // --- Background components ---
  // Elemento (não componente) para não remontar a malha a cada tecla e reiniciar a animação
  const formBackground = (
    <>
      <div className="absolute inset-0 bg-[var(--ba-bg)]" aria-hidden="true" />
      <MeshBackground grid className="motion-reduce:[&_.ba-blob]:!animate-none" />
    </>
  );

  // O arquivo do logo tem margem interna; o recorte por CSS evita redesenhar a marca
  const brandLogo = (
    <Link href="/" aria-label="Bolsa Atleta USA" className="relative block h-[42px] w-[88px] flex-none overflow-hidden touch-manipulation sm:h-[50px] sm:w-[104px]">
      <img
        src={logoHorizontal.src}
        alt="Bolsa Atleta USA"
        width={757}
        height={506}
        className="absolute -left-2 -top-3 h-auto w-[104px] max-w-none sm:-left-[9px] sm:-top-3.5 sm:w-[124px]"
      />
    </Link>
  );

  // --- Animation ---
  const variants = {
    enter: (dir: "forward" | "back") => ({ opacity: 0, y: dir === "forward" ? 20 : -20 }),
    center: { opacity: 1, y: 0 },
    exit: (dir: "forward" | "back") => ({ opacity: 0, y: dir === "forward" ? -20 : 20 }),
  };

  // --- Shared input styles ---
  // Superfície única dos campos: branco translúcido sobre o vidro, foco com anel azul
  const fieldSurfaceClass = "w-full rounded-2xl border border-[var(--ba-stroke)] bg-white/75 text-[16px] md:text-[17px] text-[var(--ba-ink)] shadow-[inset_0_1px_2px_rgba(15,35,87,0.05)] transition-[border-color,box-shadow,background-color] duration-300 hover:border-[rgba(31,63,163,0.26)] focus:outline-none focus-visible:outline-none focus:border-[var(--ba-blue-2)] focus:bg-white focus:ring-4 focus:ring-[rgba(71,107,192,0.18)] focus-visible:ring-4 focus-visible:ring-[rgba(71,107,192,0.18)] focus-visible:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-[var(--ba-wine)]";
  const inputClass = `${fieldSurfaceClass} h-[54px] sm:h-[58px] px-4 placeholder:text-[var(--ba-ink-3)]/75`;
  const textareaClass = `${fieldSurfaceClass} px-4 py-3.5 placeholder:text-[var(--ba-ink-3)]/75 resize-none`;
  const selectTriggerClass = `${fieldSurfaceClass} h-[54px] sm:h-[58px] px-4 py-0 ring-offset-0 data-[state=open]:border-[var(--ba-blue-2)] data-[state=open]:ring-4 data-[state=open]:ring-[rgba(71,107,192,0.18)] data-[placeholder]:text-[var(--ba-ink-3)] [&>span]:line-clamp-1 [&>svg]:text-[var(--ba-ink-3)] [&>svg]:opacity-100`;
  const selectContentClass = "bg-white/95 backdrop-blur-2xl border border-[var(--ba-stroke)] text-[var(--ba-ink)] rounded-2xl p-1.5 shadow-[var(--ba-shadow-lg)] z-[100] w-[var(--radix-select-trigger-width)] max-h-[280px] overflow-hidden";
  const selectItemClass = "text-[var(--ba-ink-2)] focus:bg-[rgba(31,63,163,0.07)] focus:text-[var(--ba-navy)] cursor-pointer text-[16px] sm:text-[15px] py-3.5 sm:py-3 pl-4 pr-12 rounded-xl transition-colors duration-200 outline-none my-0.5 data-[state=checked]:text-[var(--ba-blue)] data-[state=checked]:font-semibold data-[state=checked]:bg-[rgba(31,63,163,0.05)] active:bg-[rgba(31,63,163,0.1)]";
  const phoneInputClass = "rounded-2xl border border-[var(--ba-stroke)] bg-white/75 px-3 shadow-[inset_0_1px_2px_rgba(15,35,87,0.05)] hover:border-[rgba(31,63,163,0.26)] focus-within:border-[var(--ba-blue-2)] focus-within:bg-white focus-within:ring-4 focus-within:ring-[rgba(71,107,192,0.18)]";
  const labelClass = "text-[var(--ba-ink-2)] text-[13.5px] sm:text-sm font-semibold mb-2 block";
  const optionalClass = "font-normal text-[var(--ba-ink-3)]";
  const questionClass = "font-[family-name:var(--ba-display)] text-[var(--ba-ink)] text-[21px] sm:text-[26px] font-semibold tracking-[-0.03em] leading-[1.2]";
  const fieldGroupClass = "space-y-5 sm:space-y-6";

  const FieldError = ({ field }: { field: keyof FormData }) => {
    const err = errors[field];
    if (!err) return null;
    return (
      <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-2 flex items-start gap-1.5 text-[13.5px] font-medium leading-snug text-[var(--ba-wine)]">
        <AlertCircle className="mt-[1px] h-4 w-4 flex-none" aria-hidden="true" />
        {translateError(err.message as string)}
      </motion.p>
    );
  };

  // Radio option component
  const RadioOption = ({ field, value, label, onReselect }: { field: keyof FormData; value: string; label: string; onReselect?: () => void }) => {
    const current = watch(field) as string;
    const isSelected = current === value;
    return (
      <label
        onClick={() => {
          if (isSelected && onReselect && !isNavigatingRef.current) {
            if (autoAdvanceTimerRef.current) {
              clearTimeout(autoAdvanceTimerRef.current);
            }
            autoAdvanceTimerRef.current = setTimeout(() => {
              autoAdvanceTimerRef.current = null;
              onReselect();
            }, 350);
          }
        }}
        className={`flex items-center gap-3.5 px-4 py-3.5 sm:px-5 sm:py-4 rounded-2xl border cursor-pointer transition-[border-color,background-color,box-shadow,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.985] min-h-[56px] has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-[rgba(71,107,192,0.28)] ${isSelected
          ? "border-[var(--ba-blue-2)] bg-[rgba(233,239,252,0.92)] shadow-[0_0_0_1px_var(--ba-blue-2),0_10px_26px_-14px_rgba(31,63,163,0.55)]"
          : "border-[var(--ba-stroke)] bg-white/70 shadow-[var(--ba-shadow-sm)] hover:-translate-y-px hover:border-[rgba(31,63,163,0.3)] hover:bg-white"
          }`}
      >
        <RadioGroupItem value={value} className="h-[22px] w-[22px] min-w-[22px] min-h-[22px] border-2 border-[rgba(52,66,106,0.4)] bg-white text-[var(--ba-blue)] data-[state=checked]:border-[var(--ba-blue)] focus-visible:ring-0 focus-visible:ring-offset-0" />
        <span className={`text-[15px] sm:text-base leading-snug ${isSelected ? "font-semibold text-[var(--ba-navy)]" : "font-medium text-[var(--ba-ink)]"}`}>{label}</span>
      </label>
    );
  };

  // Handle radio auto-advance for single-radio steps
  const handleRadioChange = (field: keyof FormData, value: string, step: number) => {
    setValue(field, value);
    if (autoAdvanceSteps.includes(step)) {
      if (autoAdvanceTimerRef.current) {
        clearTimeout(autoAdvanceTimerRef.current);
      }
      autoAdvanceTimerRef.current = setTimeout(() => {
        autoAdvanceTimerRef.current = null;
        nextStep();
      }, 350);
    }
  };

  // --- Render step content ---
  const renderStepContent = () => {
    switch (currentStep) {
      case STAGE_1_INTRO:
        return null;

      // ===== STEP 1: Informações Iniciais =====
      case 1:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step1.header")} />
            <div>
              <label className={labelClass}>{t("form.step1.name.label")}</label>
              <Input {...register("athleteName")} placeholder={t("form.step1.name.placeholder")} className={inputClass} autoFocus />
              <FieldError field="athleteName" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step1.birth.label")}</label>
              <Input
                {...register("birthDate")}
                type="date"
                min={limitesNascimento?.min}
                max={limitesNascimento?.max}
                aria-invalid={errors.birthDate ? true : undefined}
                className={`${inputClass} [color-scheme:light]`}
              />
              <FieldError field="birthDate" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step1.whatsapp.label")}</label>
              <FormPhoneInput
                value={watch("whatsapp")}
                onChange={(v) => setValue("whatsapp", v, { shouldValidate: true })}
                placeholder="(11) 99999-9999"
                className={phoneInputClass}
              />
              <FieldError field="whatsapp" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step1.schoolYear.label")}</label>
              <Select
                value={watch("schoolYear")}
                onValueChange={(v) => {
                  setValue("schoolYear", v, { shouldValidate: true });
                  // A coerência data × série mora no campo da data: trocar a
                  // série revalida a data (o erro some na hora se ficou ok).
                  if (errors.birthDate) void trigger("birthDate");
                }}
              >
                <SelectTrigger className={selectTriggerClass}>
                  <SelectValue placeholder={t("form.step1.schoolYear.placeholder")} />
                </SelectTrigger>
                <SelectContent 
                  position="popper"
                  side="bottom"
                  sideOffset={8}
                  className={selectContentClass}
                >
                  {[
                    { value: "before_7th",          label: t("form.step1.schoolYear.opt_before_7th") },
                    { value: "8th_grade",            label: t("form.step1.schoolYear.opt_8th") },
                    { value: "9th_grade",            label: t("form.step1.schoolYear.opt_9th") },
                    { value: "hs_1st",               label: t("form.step1.schoolYear.opt_hs1") },
                    { value: "hs_2nd",               label: t("form.step1.schoolYear.opt_hs2") },
                    { value: "hs_3rd",               label: t("form.step1.schoolYear.opt_hs3") },
                    { value: "graduated_last_year",  label: t("form.step1.schoolYear.opt_grad_last") },
                    { value: "graduated_2plus",      label: t("form.step1.schoolYear.opt_grad_2plus") },
                  ].map((opt) => (
                    <SelectItem
                      key={opt.value}
                      value={opt.value}
                      className={selectItemClass}
                    >
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError field="schoolYear" />
            </div>
          </div>
        );

      // ===== STEP 2: Base Educacional =====
      case 2:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step2.header")} />
            <div>
              <label className={labelClass}>{t("form.step2.school.label")}</label>
              <Input {...register("currentSchool")} placeholder={t("form.step2.school.placeholder")} className={inputClass} autoFocus />
              <FieldError field="currentSchool" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step2.cityState.label")}</label>
              <Input {...register("cityState")} placeholder={t("form.step2.cityState.placeholder")} className={inputClass} />
              <FieldError field="cityState" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step2.educationModel.label")}</label>
              <RadioGroup
                onValueChange={(v) => setValue("educationalModel", v)}
                value={watch("educationalModel")}
                className="space-y-2.5"
              >
                {([
                  { value: "Bilíngue",      label: t("form.step2.educationModel.bilingual") },
                  { value: "Internacional", label: t("form.step2.educationModel.international") },
                  { value: "Tradicional",   label: t("form.step2.educationModel.traditional") },
                  { value: "Outro",         label: t("form.step2.educationModel.other") },
                ] as const).map(opt => (
                  <RadioOption key={opt.value} field="educationalModel" value={opt.value} label={opt.label} />
                ))}
              </RadioGroup>
              <FieldError field="educationalModel" />
            </div>
          </div>
        );

      // ===== STEP 3: Trajetória Esportiva =====
      case 3:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step3.header")} />
            <div>
              <label className={labelClass}>{t("form.step3.position.label")}</label>
              <Input {...register("position")} placeholder={t("form.step3.position.placeholder")} className={inputClass} autoFocus />
              <FieldError field="position" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step3.clubs.label")}</label>
              <Textarea
                {...register("clubHistory")}
                placeholder={t("form.step3.clubs.placeholder")}
                className={`${textareaClass} min-h-[110px]`}
              />
              <FieldError field="clubHistory" />
            </div>
            <div>
              <label className={labelClass}>
                {t("form.step3.achievements.label")} <span className={optionalClass}>({t("form.optional")})</span>
              </label>
              <Textarea
                {...register("achievements")}
                placeholder={t("form.step3.achievements.placeholder")}
                className={`${textareaClass} min-h-[88px]`}
              />
            </div>
            <div>
              <label className={labelClass}>
                {t("form.step3.instagram.label")} <span className={optionalClass}>({t("form.optional")})</span>
              </label>
              <Input {...register("instagram")} placeholder={t("form.step3.instagram.placeholder")} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>
                {t("form.step3.video.label")} <span className={optionalClass}>({t("form.optional")})</span>
              </label>
              <Input
                {...register("videoHighlights")}
                type="url"
                placeholder={t("form.step3.video.placeholder")}
                className={inputClass}
              />
              <FieldError field="videoHighlights" />
              <p className="text-[var(--ba-ink-3)] text-xs mt-2">
                {t("form.step3.video.helper")}
              </p>
            </div>
          </div>
        );

      // ===== STEP 4: Momento de Início =====
      case 4:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step4.header")} />
            <h2 className={questionClass}>
              {t("form.step4.question")}
            </h2>
            <RadioGroup
              onValueChange={(v) => handleRadioChange("startTiming", v, 4)}
              value={watch("startTiming")}
              className="space-y-2.5"
            >
              {([
                { value: "Próximo ano letivo",              label: t("form.step4.nextYear") },
                { value: "Em até 2 anos",                   label: t("form.step4.twoYears") },
                { value: "Apenas avaliando possibilidades", label: t("form.step4.exploring") },
                { value: "Ainda sem definição",             label: t("form.step4.undefined") },
              ] as const).map(opt => (
                <RadioOption key={opt.value} field="startTiming" value={opt.value} label={opt.label} onReselect={() => nextStep()} />
              ))}
            </RadioGroup>
            <FieldError field="startTiming" />
          </div>
        );

      // ===== STEP 5: Direção do Projeto =====
      case 5:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step5.header")} />
            <h2 className={questionClass}>
              {t("form.step5.question")}
            </h2>
            <RadioGroup
              onValueChange={(v) => handleRadioChange("projectDirection", v, 5)}
              value={watch("projectDirection")}
              className="space-y-2.5"
            >
              {([
                { value: "Formação acadêmica de excelência",         label: t("form.step5.academic") },
                { value: "Planejamento universitário estruturado",   label: t("form.step5.university") },
                { value: "Desenvolvimento esportivo consistente",    label: t("form.step5.sports") },
                { value: "Formação humana com visão de longo prazo", label: t("form.step5.human") },
                { value: "Integração entre todos os pilares",        label: t("form.step5.integrated") },
              ] as const).map(opt => (
                <RadioOption key={opt.value} field="projectDirection" value={opt.value} label={opt.label} onReselect={() => nextStep()} />
              ))}
            </RadioGroup>
            <FieldError field="projectDirection" />
          </div>
        );

      // ===== STAGE 2 INTRO =====
      case STAGE_2_INTRO:
        return (
          <div className="relative space-y-5 sm:space-y-7 py-1 sm:py-3">
            <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-16 h-56 w-56 rounded-full bg-[radial-gradient(circle,rgba(184,54,74,0.16),rgba(184,54,74,0)_68%)] blur-2xl" />
            {/* Marco visual da virada de etapa: a 1 concluída, a 2 começando */}
            <div className="relative flex items-center gap-2.5" aria-hidden="true">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[rgba(31,63,163,0.07)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ba-blue)] shadow-[inset_0_0_0_1px_var(--ba-stroke)]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t("form.stage1Badge")}
              </span>
              <span className="h-px w-8 bg-gradient-to-r from-[var(--ba-blue-2)] to-[var(--ba-wine-2)] sm:w-14" />
              <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[var(--ba-blue)] to-[var(--ba-wine)] px-3 py-1.5 text-[12px] font-semibold text-white shadow-[0_8px_20px_-10px_rgba(144,36,52,0.7)]">
                <span className="h-1.5 w-1.5 rounded-full bg-white" />
                {t("form.stage2Badge")}
              </span>
            </div>
            <span className="ba-eyebrow relative bg-[rgba(31,63,163,0.06)] shadow-[inset_0_0_0_1px_var(--ba-stroke)]">
              <span className="ba-dot" aria-hidden="true" />
              {t("form.stage2.badge")}
            </span>
            <h1 className="relative font-[family-name:var(--ba-display)] text-[clamp(34px,8.5vw,52px)] font-bold leading-[1.04] tracking-[-0.04em] text-[var(--ba-ink)]">
              {t("form.stage2.title1")}{" "}
              <span className="ba-serif ba-grad-text">{t("form.stage2.title2")}</span>
            </h1>
            <div className="ba-lead relative max-w-[52ch] space-y-4">
              <p>{t("form.stage2.line1")}</p>
              <p>{t("form.stage2.line2")}</p>
            </div>
            <button
              type="button"
              onClick={nextStep}
              className="ba-btn ba-btn-primary relative mt-2 w-full !min-h-[56px] !text-[16px] touch-manipulation sm:w-auto sm:!px-8"
            >
              {t("form.stage2.cta")}
              <span className="ba-arrow"><ArrowRight /></span>
            </button>
          </div>
        );

      // ===== STEP 7: Base Acadêmica =====
      case 7:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step7.header")} />
            <div>
              <label className={labelClass}>{t("form.step7.performance.label")}</label>
              <RadioGroup
                onValueChange={(v) => setValue("academicPerformance", v)}
                value={watch("academicPerformance")}
                className="space-y-2.5"
              >
                {([
                  { value: "Alto e consistente",              label: t("form.step7.performance.high") },
                  { value: "Bom com potencial de evolução",   label: t("form.step7.performance.good") },
                  { value: "Mediano, mas comprometido",       label: t("form.step7.performance.average") },
                  { value: "Necessita redirecionamento acadêmico", label: t("form.step7.performance.needs") },
                ] as const).map(opt => (
                  <RadioOption key={opt.value} field="academicPerformance" value={opt.value} label={opt.label} />
                ))}
              </RadioGroup>
              <FieldError field="academicPerformance" />
            </div>
            <div className="pt-2">
              <label className={labelClass}>{t("form.step7.english.label")}</label>
              <RadioGroup
                onValueChange={(v) => setValue("englishLevel", v)}
                value={watch("englishLevel")}
                className="space-y-2.5"
              >
                {([
                  { value: "Fluente",       label: t("form.step7.english.fluent") },
                  { value: "Avançado",      label: t("form.step7.english.advanced") },
                  { value: "Intermediário", label: t("form.step7.english.intermediate") },
                  { value: "Básico",        label: t("form.step7.english.basic") },
                ] as const).map(opt => (
                  <RadioOption key={opt.value} field="englishLevel" value={opt.value} label={opt.label} />
                ))}
              </RadioGroup>
              <FieldError field="englishLevel" />
            </div>
          </div>
        );

      // ===== STEP 8: Perfil Comportamental =====
      case 8:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step8.header")} />
            <h2 className={questionClass}>
              {t("form.step8.question")}
            </h2>
            <RadioGroup
              onValueChange={(v) => handleRadioChange("behavioralProfile", v, 8)}
              value={watch("behavioralProfile")}
              className="space-y-2.5"
            >
              {([
                { value: "Preparado para avançar",                        label: t("form.step8.ready") },
                { value: "Interessado, com necessidade de orientação",    label: t("form.step8.interested") },
                { value: "Está conhecendo melhor essa possibilidade",     label: t("form.step8.exploring") },
              ] as const).map(opt => (
                <RadioOption key={opt.value} field="behavioralProfile" value={opt.value} label={opt.label} onReselect={() => nextStep()} />
              ))}
            </RadioGroup>
            <FieldError field="behavioralProfile" />
          </div>
        );

      // ===== STEP 9: Comprometimento =====
      case 9:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step9.header")} />
            <h2 className={questionClass}>
              {t("form.step9.question")}
            </h2>
            <RadioGroup
              onValueChange={(v) => handleRadioChange("youthCommitment", v, 9)}
              value={watch("youthCommitment")}
              className="space-y-2.5"
            >
              {([
                { value: "Sim, demonstra iniciativa",            label: t("form.step9.initiative") },
                { value: "Sim, mas precisa de direcionamento",   label: t("form.step9.guidance") },
                { value: "Ainda em processo de maturação",       label: t("form.step9.maturing") },
              ] as const).map(opt => (
                <RadioOption key={opt.value} field="youthCommitment" value={opt.value} label={opt.label} onReselect={() => nextStep()} />
              ))}
            </RadioGroup>
            <FieldError field="youthCommitment" />
          </div>
        );

      // ===== STEP 10: Decisão Familiar =====
      case 10:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step10.header")} />
            <h2 className={questionClass}>
              {t("form.step10.question")}
            </h2>
            <RadioGroup
              onValueChange={(v) => handleRadioChange("familyDecision", v, 10)}
              value={watch("familyDecision")}
              className="space-y-2.5"
            >
              {([
                {
                  value: "É uma decisão amadurecida ao longo do tempo, já integrada ao planejamento familiar",
                  label: t("form.step10.mature"),
                },
                {
                  value: "É uma decisão recente, mas com intenção clara de avançar",
                  label: t("form.step10.recent"),
                },
                {
                  value: "Estamos conhecendo melhor essa possibilidade antes de decidir",
                  label: t("form.step10.exploring"),
                },
              ] as const).map(opt => (
                <RadioOption key={opt.value} field="familyDecision" value={opt.value} label={opt.label} onReselect={() => nextStep()} />
              ))}
            </RadioGroup>
            <FieldError field="familyDecision" />
          </div>
        );

      // ===== STEP 11: Estrutura Estratégica =====
      case 11: {
        const investmentRanges = [
          { value: "15k-20k",  label: t("form.step11.range1") },
          { value: "20k-30k",  label: t("form.step11.range2") },
          { value: "30k-40k",  label: t("form.step11.range3") },
          { value: "40k-50k",  label: t("form.step11.range4") },
          { value: "50k-70k",  label: t("form.step11.range5") },
          { value: "over-70k", label: t("form.step11.range6") },
        ];
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step11.header")} />
            <p className="text-[var(--ba-ink-2)] text-[14.5px] leading-relaxed">
              {t("form.step11.desc1")}
            </p>
            <p className="text-[var(--ba-ink-3)] text-[13.5px] leading-relaxed">
              {t("form.step11.desc2")}
            </p>
            <h2 className={`${questionClass} pt-2`}>
              {t("form.step11.question")}
            </h2>
            <p className="text-[var(--ba-ink-3)] text-[13px] italic">{t("form.step11.helper")}</p>
            <RadioGroup
              onValueChange={(v) => handleRadioChange("investmentRange", v, 11)}
              value={watch("investmentRange")}
              className="space-y-2.5"
            >
              {investmentRanges.map(r => (
                <RadioOption key={r.value} field="investmentRange" value={r.value} label={r.label} onReselect={() => nextStep()} />
              ))}
            </RadioGroup>
            <p className="text-[var(--ba-ink-3)] text-xs text-center pt-2">
              {t("form.step11.footer")}
            </p>
            <FieldError field="investmentRange" />
          </div>
        );
      }

      // ===== STEP 12: Responsável Legal =====
      case 12:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step12.header")} />
            <div>
              <label className={labelClass}>{t("form.step12.name.label")}</label>
              <Input {...register("guardianName")} placeholder={t("form.step12.name.placeholder")} className={inputClass} autoFocus />
              <FieldError field="guardianName" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step12.profession.label")}</label>
              <Input {...register("guardianProfession")} placeholder={t("form.step12.profession.placeholder")} className={inputClass} />
              <FieldError field="guardianProfession" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step12.phone.label")}</label>
              <FormPhoneInput
                value={watch("guardianWhatsapp")}
                onChange={(v) => setValue("guardianWhatsapp", v, { shouldValidate: true })}
                placeholder="(11) 99999-9999"
                className={phoneInputClass}
              />
              <FieldError field="guardianWhatsapp" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step12.email.label")}</label>
              <Input {...register("guardianEmail")} type="email" placeholder={t("form.step12.email.placeholder")} className={inputClass} />
              <FieldError field="guardianEmail" />
            </div>
            <div>
              <label className={labelClass}>{t("form.step12.secondGuardian.label")}</label>
              <RadioGroup
                onValueChange={(v) => {
                  setValue("hasSecondGuardian", v, { shouldValidate: true });
                  if (v === "nao") {
                    setValue("guardianProfession2", "", { shouldValidate: true });
                    setValue("guardianName2", "", { shouldValidate: true });
                    setValue("guardianWhatsapp2", "", { shouldValidate: true });
                    setValue("guardianEmail2", "", { shouldValidate: true });
                  }
                }}
                value={watch("hasSecondGuardian")}
                className="space-y-2.5"
              >
                {([
                  { value: "sim", label: t("form.step12.secondGuardian.yes") },
                  { value: "nao", label: t("form.step12.secondGuardian.no") },
                ] as const).map(opt => (
                  <RadioOption key={opt.value} field="hasSecondGuardian" value={opt.value} label={opt.label} />
                ))}
              </RadioGroup>
              <FieldError field="hasSecondGuardian" />
            </div>
            {watch("hasSecondGuardian") === "sim" && (
              <>
                <div>
                  <label className={labelClass}>{t("form.step12.secondGuardian.name.label")}</label>
                  <Input {...register("guardianName2")} placeholder={t("form.step12.secondGuardian.name.placeholder")} className={inputClass} />
                  <FieldError field="guardianName2" />
                </div>
                <div>
                  <label className={labelClass}>{t("form.step12.profession2.label")}</label>
                  <Input {...register("guardianProfession2")} placeholder={t("form.step12.profession2.placeholder")} className={inputClass} />
                  <FieldError field="guardianProfession2" />
                </div>
                <div>
                  <label className={labelClass}>{t("form.step12.secondGuardian.phone.label")}</label>
                  <FormPhoneInput
                    value={watch("guardianWhatsapp2") ?? ""}
                    onChange={(v) => setValue("guardianWhatsapp2", v, { shouldValidate: true })}
                    placeholder="(11) 99999-9999"
                    className={phoneInputClass}
                  />
                  <FieldError field="guardianWhatsapp2" />
                </div>
                <div>
                  <label className={labelClass}>{t("form.step12.secondGuardian.email.label")}</label>
                  <Input {...register("guardianEmail2")} type="email" placeholder={t("form.step12.secondGuardian.email.placeholder")} className={inputClass} />
                  <FieldError field="guardianEmail2" />
                </div>
              </>
            )}
            <div>
              <label className={labelClass}>
                {t("form.step12.travel.label")} <span className={optionalClass}>({t("form.optional")})</span>
              </label>
              <RadioGroup
                onValueChange={(v) => setValue("viajouExterior", v)}
                value={watch("viajouExterior")}
                className="space-y-2.5"
              >
                {([
                  { value: "sim", label: t("form.step12.travel.yes") },
                  { value: "nao", label: t("form.step12.travel.no") },
                ] as const).map(opt => (
                  <RadioOption key={opt.value} field="viajouExterior" value={opt.value} label={opt.label} />
                ))}
              </RadioGroup>
            </div>
            <div>
              <label className={labelClass}>
                {t("form.step12.source.label")} <span className={optionalClass}>({t("form.optional")})</span>
              </label>
              <Select
                value={watch("comoConheceu")}
                onValueChange={(v) => setValue("comoConheceu", v)}
              >
                <SelectTrigger className={selectTriggerClass}>
                  <SelectValue placeholder={t("form.step12.source.placeholder")} />
                </SelectTrigger>
                <SelectContent
                  position="popper"
                  side="bottom"
                  sideOffset={8}
                  className={selectContentClass}
                >
                  {[
                    { value: "indicacao", label: t("form.step12.source.referral") },
                    { value: "instagram", label: t("form.step12.source.instagram") },
                    { value: "google",    label: t("form.step12.source.google") },
                    { value: "anuncio",   label: t("form.step12.source.ad") },
                    { value: "youtube",   label: t("form.step12.source.youtube") },
                    { value: "outro",     label: t("form.step12.source.other") },
                  ].map((opt) => (
                    <SelectItem
                      key={opt.value}
                      value={opt.value}
                      className={selectItemClass}
                    >
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        );

      // ===== STEP 13: Endereço Residencial (FINAL STEP WITH SUBMIT) =====
      case 13:
        return (
          <div className={fieldGroupClass}>
            <StepHeader title={t("form.step13.header")} />

            {/* País */}
            <div>
              <label className={labelClass}>{t("form.step13.country.label")}</label>
              <CountrySelect
                value={watch("country") || "BR"}
                onChange={(v) => setValue("country", v, { shouldValidate: true })}
                className={`${fieldSurfaceClass} h-[54px] sm:h-[58px] px-4 py-0 data-[state=open]:border-[var(--ba-blue-2)] data-[state=open]:ring-4 data-[state=open]:ring-[rgba(71,107,192,0.18)] [&>svg]:text-[var(--ba-ink-3)]`}
              />
              <FieldError field="country" />
            </div>

            {watch("country") === "BR" ? (
              <>
                <div>
                  <label className={labelClass}>{t("form.step13.cep.label")}</label>
                  <Input
                    {...register("addressCep")}
                    placeholder={t("form.step13.cep.placeholder")}
                    className={inputClass}
                    onChange={(e) => {
                      let v = e.target.value.replace(/\D/g, "");
                      if (v.length > 8) v = v.slice(0, 8);
                      if (v.length > 5) {
                        v = v.replace(/^(\d{5})(\d)/, "$1-$2");
                      }
                      setValue("addressCep", v, { shouldValidate: true });
                      if (v.replace("-", "").length === 8) {
                        fetchAddressByCep(v);
                      }
                    }}
                    disabled={isFetchingCep}
                  />
                  {isFetchingCep && (
                    <p className="text-[var(--ba-ink-3)] text-xs mt-2 flex items-center gap-1.5">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {t("form.step13.cep.searching")}
                    </p>
                  )}
                  {cepError && (
                    <p className="text-[var(--ba-wine)] text-[13.5px] font-medium mt-2">{cepError}</p>
                  )}
                  <FieldError field="addressCep" />
                </div>

                <div>
                  <label className={labelClass}>{t("form.step13.street.label")}</label>
                  <Input
                    {...register("addressStreet")}
                    placeholder={t("form.step13.street.placeholder")}
                    className={inputClass}
                    disabled={isFetchingCep}
                  />
                  <FieldError field="addressStreet" />
                </div>

                <div className="grid grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <label className={labelClass}>{t("form.step13.number.label")}</label>
                    <Input
                      {...register("addressNumber")}
                      placeholder={t("form.step13.number.placeholder")}
                      className={inputClass}
                      disabled={isFetchingCep}
                    />
                    <FieldError field="addressNumber" />
                  </div>
                  <div>
                    <label className={labelClass}>
                      {t("form.step13.complement.label")} <span className={optionalClass}>({t("form.optional")})</span>
                    </label>
                    <Input
                      {...register("addressComplement")}
                      placeholder={t("form.step13.complement.placeholder")}
                      className={inputClass}
                      disabled={isFetchingCep}
                    />
                  </div>
                </div>

                <div>
                  <label className={labelClass}>{t("form.step13.neighborhood.label")}</label>
                  <Input
                    {...register("addressNeighborhood")}
                    placeholder={t("form.step13.neighborhood.placeholder")}
                    className={inputClass}
                    disabled={isFetchingCep}
                  />
                  <FieldError field="addressNeighborhood" />
                </div>

                <div className="grid grid-cols-[1fr_auto] gap-3 sm:gap-4">
                  <div>
                    <label className={labelClass}>{t("form.step13.city.label")}</label>
                    <Input
                      {...register("addressCity")}
                      placeholder={t("form.step13.city.placeholder")}
                      className={inputClass}
                      disabled={isFetchingCep}
                    />
                    <FieldError field="addressCity" />
                  </div>
                  <div className="w-20 sm:w-24">
                    <label className={labelClass}>{t("form.step13.state.label")}</label>
                    <Input
                      {...register("addressState")}
                      placeholder={t("form.step13.state.placeholder")}
                      className={`${inputClass} text-center`}
                      disabled={isFetchingCep}
                    />
                    <FieldError field="addressState" />
                  </div>
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className={labelClass}>{t("form.step13.city.label")}</label>
                  <Input
                    {...register("addressCity")}
                    placeholder={t("form.step13.city.placeholder")}
                    className={inputClass}
                  />
                  <FieldError field="addressCity" />
                </div>

                <div>
                  <label className={labelClass}>
                    {t("form.step13.postalCode.label")} <span className={optionalClass}>({t("form.optional")})</span>
                  </label>
                  <Input
                    {...register("addressCep")}
                    placeholder={t("form.step13.postalCode.placeholder")}
                    className={inputClass}
                  />
                </div>

                <div>
                  <label className={labelClass}>
                    {t("form.step13.address.label")} <span className={optionalClass}>({t("form.optional")})</span>
                  </label>
                  <Input
                    {...register("addressStreet")}
                    placeholder={t("form.step13.address.placeholder")}
                    className={inputClass}
                  />
                </div>
              </>
            )}

            {submissionError && (
              <div role="alert" className="flex items-start gap-3 p-4 rounded-2xl bg-[rgba(144,36,52,0.06)] border border-[rgba(144,36,52,0.22)]">
                <AlertCircle className="w-5 h-5 text-[var(--ba-wine)] flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="text-[var(--ba-wine)] text-sm font-semibold">{t("form.error.title")}</p>
                  <p className="text-[var(--ba-ink-2)] text-[13px] mt-0.5">{translateError(submissionError)}</p>
                </div>
              </div>
            )}
          </div>
        );

      default:
        return null;
    }
  };

  // Step header component
  const StepHeader = ({ title }: { title: string }) => (
    <div className="mb-2 sm:mb-3">
      <span className="ba-eyebrow bg-[rgba(31,63,163,0.06)] !py-[7px] !text-[11.5px] shadow-[inset_0_0_0_1px_var(--ba-stroke)] sm:!text-[12px]">
        <span className="ba-dot" aria-hidden="true" />
        {title}
      </span>
    </div>
  );

  // Get button config for current step
  const getNavConfig = () => {
    const isIntro = currentStep === STAGE_1_INTRO || currentStep === STAGE_2_INTRO;
    const isLastStep = currentStep === STAGE_2_END;
    const isSingleRadio = autoAdvanceSteps.includes(currentStep);
    const showBack = currentStep > STAGE_1_START && currentStep !== STAGE_1_INTRO;
    const showNext = !isIntro && !isLastStep && !isSingleRadio;
    const showSubmit = isLastStep;
    const isStage1Last = currentStep === STAGE_1_END;
    const nextLabel = isStage1Last ? t("form.nav.proceed") : t("form.nav.confirm");

    return { showBack, showNext, showSubmit, nextLabel };
  };

  // ===== WELCOME INTRO =====
  if (showIntro) {
    return (
      <div className="min-h-[100dvh] relative isolate flex flex-col overflow-hidden text-[var(--ba-ink)] font-[family-name:var(--ba-body)]">
        {formBackground}
        <header className="relative z-50 flex-shrink-0 px-4 pt-3 sm:px-8 sm:pt-4">
          <div className="ba-glass mx-auto flex h-[58px] max-w-6xl items-center justify-between rounded-full pl-3.5 pr-2 sm:h-[66px] sm:pl-5 sm:pr-3">
            {brandLogo}
            <div className="flex items-center gap-2 sm:gap-3">
              <LanguageSelector variant="light" size="default" />
              <div className="flex items-center gap-1.5 rounded-full bg-white/60 px-2.5 py-1.5 text-xs font-medium text-[var(--ba-ink-2)] shadow-[inset_0_0_0_1px_var(--ba-stroke)] sm:gap-2 sm:px-3 sm:text-[13px]">
                <Lock className="w-3.5 h-3.5 text-[var(--ba-blue)]" />
                <span className="hidden sm:inline">{t("header.protectedData")}</span>
              </div>
            </div>
          </div>
        </header>
        <main className="relative z-10 flex-1 flex flex-col justify-center px-4 sm:px-8 py-6 sm:py-12">
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
            className="ba-glass relative w-full max-w-[640px] mx-auto overflow-hidden rounded-[28px] px-[18px] py-7 sm:rounded-[32px] sm:px-12 sm:py-12"
          >
            <div aria-hidden="true" className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-[radial-gradient(circle,rgba(143,168,236,0.45),rgba(143,168,236,0)_68%)] blur-2xl" />
            <div aria-hidden="true" className="pointer-events-none absolute -bottom-24 -left-16 h-64 w-64 rounded-full bg-[radial-gradient(circle,rgba(184,54,74,0.14),rgba(184,54,74,0)_68%)] blur-2xl" />

            <span className="ba-eyebrow relative mb-5 bg-[rgba(31,63,163,0.06)] shadow-[inset_0_0_0_1px_var(--ba-stroke)] sm:mb-6">
              <span className="ba-dot" aria-hidden="true" />
              {t("form.welcome.badge")}
            </span>

            <h1 className="relative mb-5 font-[family-name:var(--ba-display)] text-[clamp(30px,7.6vw,46px)] font-bold leading-[1.06] tracking-[-0.04em] text-[var(--ba-ink)] sm:mb-7">
              {t("form.welcome.title1")}<br />
              <span className="ba-serif ba-grad-text text-[1.08em]">{t("form.welcome.title2")}</span>
            </h1>

            <div className="relative space-y-4 text-[15.5px] leading-[1.65] text-[var(--ba-ink-2)] sm:text-[17px] mb-8 sm:mb-10">
              <p>{t("form.welcome.line1")}</p>
              <p>
                {t("form.welcome.line2")} <strong className="font-semibold text-[var(--ba-ink)]">{t("form.welcome.line2Bold")}</strong>
              </p>
              <p>{t("form.welcome.line3")}</p>
              <p>{t("form.welcome.line4")}</p>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowIntro(false);
                if (currentStep === STAGE_1_INTRO) {
                  setCurrentStep(STAGE_1_START);
                }
              }}
              className="ba-btn ba-btn-primary relative w-full !min-h-[58px] !px-4 !text-[14.5px] touch-manipulation max-[360px]:!whitespace-normal sm:!px-8 sm:!text-[16px]"
            >
              {t("form.welcome.cta")}
              <span className="ba-arrow !hidden sm:!grid"><ArrowRight /></span>
            </button>
          </motion.div>
        </main>
        <footer className="relative z-10 flex-shrink-0 py-4 sm:py-5 px-4 sm:px-8 pb-[max(env(safe-area-inset-bottom),16px)]">
          <p className="text-[var(--ba-ink-3)] text-xs leading-snug text-center text-balance">
            <Lock className="mr-1 inline-block h-3 w-3 align-[-2px]" />
            {t("form.welcome.footer")}
          </p>
        </footer>
      </div>
    );
  }

  // ===== COMPLETION SCREEN =====
  if (isComplete) {
    return (
      <div className="min-h-[100dvh] relative isolate flex items-center justify-center px-4 py-8 sm:p-6 overflow-hidden text-[var(--ba-ink)] font-[family-name:var(--ba-body)]">
        {formBackground}
        <motion.div
          initial={{ scale: 0.95, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
          className="ba-glass relative z-10 w-full max-w-[440px] sm:max-w-xl rounded-[28px] px-6 py-9 sm:rounded-[32px] sm:px-12 sm:py-12"
        >
          <motion.div
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ delay: 0.2, type: "spring", stiffness: 180, damping: 15 }}
            className="w-16 h-16 sm:w-20 sm:h-20 mx-auto mb-5 sm:mb-6 rounded-full bg-gradient-to-b from-[#e7f8ef] to-[#d2f0e0] shadow-[0_0_0_8px_rgba(16,150,90,0.08),0_14px_30px_-14px_rgba(16,150,90,0.6)] flex items-center justify-center"
          >
            <CheckCircle2 className="w-8 h-8 sm:w-10 sm:h-10 text-[#0f8a53]" />
          </motion.div>

          <motion.h2
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.3 }}
            className="font-[family-name:var(--ba-display)] text-[28px] sm:text-[36px] font-bold tracking-[-0.035em] leading-[1.1] text-[var(--ba-ink)] mb-6 text-center"
          >
            {t("form.success.title")}
          </motion.h2>

          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.4 }}
            className="text-[var(--ba-ink-2)] text-[15.5px] sm:text-[17px] leading-[1.7] space-y-4 mb-8 text-left px-1"
          >
            <p>{t("form.success.line1")}</p>

            <p>{t("form.success.line2")}</p>

            <p className="text-[var(--ba-ink)] font-semibold pt-4">{t("form.success.team")}</p>
          </motion.div>


          <motion.button
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.6 }}
            onClick={handleEditResponse}
            className="block mx-auto rounded-full text-[var(--ba-ink-3)] hover:text-[var(--ba-blue)] text-sm font-medium underline underline-offset-4 transition-colors duration-300 py-2 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ba-blue-2)]"
          >
            {t("form.success.edit")}
          </motion.button>
        </motion.div>
      </div>
    );
  }

  // ===== MAIN FORM =====
  const nav = getNavConfig();

  return (
    <div className="fixed inset-0 isolate flex flex-col text-[var(--ba-ink)] font-[family-name:var(--ba-body)]">
      {formBackground}

      {/* Header */}
      <header className="relative z-50 flex-shrink-0 px-4 pt-3 sm:px-8 sm:pt-4">
        <div className="ba-glass mx-auto flex h-[58px] max-w-6xl items-center justify-between gap-2 rounded-full pl-3.5 pr-2 sm:h-[66px] sm:pl-5 sm:pr-3">
          {brandLogo}
          {/* 2-stage progress */}
          <div className="flex items-center gap-2 sm:gap-3">
            {[1, 2].map(stage => (
              <div key={stage} className="flex flex-col items-center gap-1">
                <span className={`text-[10px] sm:text-xs font-semibold tracking-[0.02em] transition-colors duration-500 ${getCurrentStage() >= stage ? "text-[var(--ba-ink)]" : "text-[var(--ba-ink-3)]"}`}>
                  {stage === 1 ? t("form.stage1Badge") : t("form.stage2Badge")}
                </span>
                <div className={`w-11 sm:w-20 h-1.5 rounded-full transition-all duration-500 ${getCurrentStage() > stage ? "bg-[var(--ba-blue)]" : getCurrentStage() === stage ? "bg-gradient-to-r from-[var(--ba-blue)] to-[var(--ba-wine)]" : "bg-[rgba(31,63,163,0.12)]"
                  }`} />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-1 sm:gap-3">
            <LanguageSelector variant="light" size="default" />
            <div className="flex items-center gap-1.5 rounded-full bg-white/60 px-2.5 py-1.5 text-xs font-medium text-[var(--ba-ink-2)] shadow-[inset_0_0_0_1px_var(--ba-stroke)] sm:px-3 sm:text-[13px]">
              <Lock className="w-3.5 h-3.5 text-[var(--ba-blue)]" />
              <span className="hidden sm:inline">{t("header.protectedData")}</span>
            </div>
          </div>
        </div>
      </header>

      {/* Main */}
      <main className="relative z-10 flex-1 flex flex-col px-4 sm:px-8 py-4 sm:py-8 overflow-y-auto overflow-x-hidden">
        <div className="ba-glass w-full max-w-2xl mx-auto mt-0 sm:my-auto rounded-[28px] px-[18px] py-6 sm:rounded-[32px] sm:px-10 sm:py-10">
          <form onSubmit={handleSubmit(onSubmit)} className="min-h-[400px] flex flex-col">
            {/* Content container with fixed height to prevent button jumping */}
            <div className="flex-1">
              <AnimatePresence mode="wait" custom={direction}>
                <motion.div
                  key={currentStep}
                  custom={direction}
                  variants={variants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.25, ease: "easeOut" }}
                >
                  {renderStepContent()}
                </motion.div>
              </AnimatePresence>
            </div>

            {/* Fixed navigation buttons container */}
            <div className="pt-6 sm:pt-8 min-h-[72px] flex items-center">
              <div className="flex items-center justify-between w-full gap-3">
                {nav.showBack ? (
                  <button
                    type="button"
                    onClick={prevStep}
                    aria-label={t("form.nav.back")}
                    className="ba-btn ba-btn-ghost !w-[52px] !px-0 touch-manipulation sm:!w-auto sm:!pl-4 sm:!pr-5"
                  >
                    <ChevronLeft className="!h-5 !w-5" />
                    <span className="hidden sm:inline">{t("form.nav.back")}</span>
                  </button>
                ) : <div />}

                {nav.showNext && (
                  <button
                    type="button"
                    onClick={nextStep}
                    className="ba-btn ba-btn-primary flex-1 touch-manipulation sm:flex-none sm:!px-7"
                  >
                    {nav.nextLabel}
                    <span className="ba-arrow"><ChevronRight /></span>
                  </button>
                )}

                {nav.showSubmit && (
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="ba-btn ba-btn-primary flex-1 touch-manipulation disabled:cursor-not-allowed disabled:opacity-70 disabled:hover:translate-y-0 sm:flex-none sm:!px-7"
                  >
                    {isSubmitting ? (
                      <><Loader2 className="animate-spin" /> {t("form.nav.submitting")}</>
                    ) : (
                      <>{t("form.nav.submit")} <span className="ba-arrow"><ArrowRight /></span></>
                    )}
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </main>

      {/* Footer Progress */}
      <footer className="relative z-10 flex-shrink-0 py-3 sm:py-5 px-4 sm:px-8 pb-[max(env(safe-area-inset-bottom),12px)]">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[var(--ba-ink-2)] text-[11px] sm:text-xs font-semibold">
              {getCurrentStage() === 1 ? t("form.stage1Badge") : t("form.stage2Badge")} {t("form.stageOf")} 2
            </span>
            <span className="text-[var(--ba-ink-2)] text-[11px] sm:text-xs font-semibold tabular-nums">
              {Math.round(getProgress())}{t("form.complete")}
            </span>
          </div>
          <div className="h-1.5 bg-[rgba(31,63,163,0.1)] rounded-full overflow-hidden shadow-[inset_0_1px_1px_rgba(15,35,87,0.06)]">
            <motion.div
              className="h-full bg-gradient-to-r from-[var(--ba-blue)] via-[#3a5fc9] to-[var(--ba-wine)] rounded-full"
              initial={{ width: 0 }}
              animate={{ width: `${getProgress()}%` }}
              transition={{ duration: 0.4, ease: "easeOut" }}
            />
          </div>
          <p className="text-[var(--ba-ink-3)] text-[10.5px] leading-snug sm:text-xs text-center text-balance mt-2.5">
            <Lock className="mr-1 inline-block h-3 w-3 align-[-2px]" />
            {t("form.welcome.footer")}
          </p>
        </div>
      </footer>
    </div>
  );
};

export default Forms;