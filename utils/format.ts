/**
 * Valor em reais no formato brasileiro, sem o "R$" (as telas já escrevem
 * "R$ " antes): 1234.5 -> "1.234,50". Valores vazios/inválidos viram "0,00".
 */
export const brl = (value: number | string | null | undefined): string => {
  const n = Number(value);
  return (Number.isFinite(n) ? n : 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

/** "1 moeda" / "2 moedas" (singular só para 1). */
export const coinsLabel = (count: number | null | undefined): string => {
  const n = Number(count) || 0;
  return `${n} ${Math.abs(n) === 1 ? 'moeda' : 'moedas'}`;
};
