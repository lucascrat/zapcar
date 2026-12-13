/**
 * AdminCityPricingView - Preços por cidade. O admin escolhe uma cidade (o
 * centro vem da busca de endereço), o raio que ela cobre e, por categoria de
 * veículo, os preços que valem ali. Campo vazio = usa o preço padrão da
 * categoria. Corrida que começa dentro do raio usa esses preços (ver
 * services/pricing.ts -> applyCityPricing).
 */

import React, { useMemo, useState } from 'react';
import { Card, Button } from '../../components/shared';
import { useToast } from '../../components/shared/Toast';
import { useVehicleCategories } from '../../contexts/VehicleCategoriesContext';
import { saveCityPricing, deleteCityPricing } from '../../../services/supabaseClient';
import { geocodeForward } from '../../../services/placesService';
import { cleanCityName } from '../../../utils/geo';
import type { CityPricing } from '../../../types';

type Tier = 'standard' | 'night' | 'dawn';
const PREFIX: Record<Tier, string> = { standard: '', night: 'night_', dawn: 'dawn_' };
const TIER_LABEL: Record<Tier, string> = { standard: 'Padrão', night: 'Noite', dawn: 'Madrugada' };
const PRICE_FIELDS: Array<{ key: 'base_price' | 'price_km' | 'price_min_fare' | 'price_per_minute'; label: string }> = [
    { key: 'base_price', label: 'Tarifa Base (R$)' },
    { key: 'price_km', label: 'Preço por KM (R$)' },
    { key: 'price_min_fare', label: 'Tarifa Mínima (R$)' },
    { key: 'price_per_minute', label: 'Preço por Minuto (R$)' },
];

const emptyForm = (slug = 'car'): Partial<CityPricing> => ({
    city_name: '',
    center_lat: undefined,
    center_lng: undefined,
    radius_km: 20,
    category_slug: slug,
    is_active: true,
});

const money = (v?: number | null) => (v === null || v === undefined ? null : `R$ ${Number(v).toFixed(2)}`);

export const AdminCityPricingView: React.FC = () => {
    const { categories, cityPricing, loading, refetch } = useVehicleCategories();
    const { success, error: toastError } = useToast();

    const [showModal, setShowModal] = useState(false);
    const [form, setForm] = useState<Partial<CityPricing>>(emptyForm());
    const [tier, setTier] = useState<Tier>('standard');
    const [saving, setSaving] = useState(false);
    const [searching, setSearching] = useState(false);
    const [foundAddress, setFoundAddress] = useState('');

    const categoryName = (slug: string) => categories.find(c => c.slug === slug)?.name || slug;
    const defaultOf = (slug: string) => categories.find(c => c.slug === slug);

    const grouped = useMemo(() => {
        const map = new Map<string, CityPricing[]>();
        for (const row of cityPricing) {
            const k = row.city_name;
            if (!map.has(k)) map.set(k, []);
            map.get(k)!.push(row);
        }
        return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
    }, [cityPricing]);

    const openCreate = (preset?: Partial<CityPricing>) => {
        const firstSlug = categories.find(c => c.is_active)?.slug || 'car';
        setForm({ ...emptyForm(firstSlug), ...preset, id: undefined });
        setFoundAddress(preset?.city_name ? 'Mesmo centro da cidade já cadastrada' : '');
        setTier('standard');
        setShowModal(true);
    };

    const openEdit = (row: CityPricing) => {
        setForm({ ...row });
        setFoundAddress('');
        setTier('standard');
        setShowModal(true);
    };

    const searchCity = async () => {
        const name = cleanCityName(form.city_name);
        if (!name) { toastError('Digite o nome da cidade.'); return; }
        setSearching(true);
        try {
            const results = await geocodeForward(`${name}, Brasil`);
            const hit = results[0];
            if (!hit) { toastError('Cidade não encontrada. Confira o nome.'); return; }
            setForm(prev => ({ ...prev, city_name: name, center_lat: hit.lat, center_lng: hit.lng }));
            setFoundAddress(hit.address);
        } finally {
            setSearching(false);
        }
    };

    const fieldValue = (key: string): number | '' => {
        const v = (form as any)[`${PREFIX[tier]}${key}`];
        return v === null || v === undefined ? '' : v;
    };
    const setField = (key: string, raw: string) => {
        const v = raw === '' ? null : parseFloat(raw);
        setForm(prev => ({ ...prev, [`${PREFIX[tier]}${key}`]: Number.isFinite(v as number) ? v : null }));
    };

    const handleSave = async () => {
        const name = cleanCityName(form.city_name);
        if (!name) { toastError('Informe a cidade.'); return; }
        if (form.center_lat == null || form.center_lng == null) { toastError('Toque em "Buscar" para localizar a cidade no mapa.'); return; }
        if (!form.category_slug) { toastError('Escolha a categoria.'); return; }
        setSaving(true);
        try {
            const err = await saveCityPricing({ ...form, city_name: name, radius_km: Number(form.radius_km) || 20 });
            if (err) { toastError(err); return; }
            success(form.id ? 'Preço atualizado!' : 'Preço da cidade criado!');
            setShowModal(false);
            await refetch();
        } finally {
            setSaving(false);
        }
    };

    const handleToggle = async (row: CityPricing) => {
        const err = await saveCityPricing({ id: row.id, is_active: !row.is_active });
        if (err) toastError(err); else await refetch();
    };

    const handleDelete = async (row: CityPricing) => {
        if (!window.confirm(`Excluir o preço de ${categoryName(row.category_slug)} em ${row.city_name}? A cidade volta a usar o preço padrão.`)) return;
        const err = await deleteCityPricing(row.id);
        if (err) toastError(err); else { success('Excluído.'); await refetch(); }
    };

    const def = defaultOf(form.category_slug || '');

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between gap-4 flex-wrap">
                <div>
                    <h2 className="text-2xl font-bold text-white flex items-center gap-2">
                        <span className="material-icons">location_city</span>
                        Preços por Cidade
                    </h2>
                    <p className="text-sm text-gray-400 mt-1">
                        Corridas que começam dentro do raio da cidade usam estes preços. Fora delas, vale o preço padrão de cada categoria.
                    </p>
                </div>
                <Button variant="primary" onClick={() => openCreate()}>
                    <span className="material-icons" style={{ fontSize: '18px' }}>add</span>
                    Nova Cidade
                </Button>
            </div>

            {loading ? (
                <div className="admin-empty-state">
                    <span className="material-icons">hourglass_empty</span>
                    <p className="admin-empty-state-title">Carregando...</p>
                </div>
            ) : grouped.length === 0 ? (
                <Card>
                    <div className="admin-empty-state">
                        <span className="material-icons">location_city</span>
                        <p className="admin-empty-state-title">Nenhuma cidade com preço próprio</p>
                        <p className="text-sm text-gray-500">Todas as corridas usam o preço padrão das categorias.</p>
                    </div>
                </Card>
            ) : (
                grouped.map(([city, rows]) => (
                    <Card key={city}>
                        <div className="admin-card-header">
                            <h3 className="admin-card-title flex items-center gap-2">
                                <span className="material-icons" style={{ fontSize: 20 }}>place</span>
                                {city}
                                <span className="text-xs text-gray-500 font-normal">raio de {Number(rows[0].radius_km)} km</span>
                            </h3>
                            <Button variant="secondary" onClick={() => openCreate({ city_name: city, center_lat: rows[0].center_lat, center_lng: rows[0].center_lng, radius_km: rows[0].radius_km })}>
                                <span className="material-icons" style={{ fontSize: 16 }}>add</span>
                                Categoria
                            </Button>
                        </div>
                        <div className="admin-card-body no-padding">
                            <table className="admin-table">
                                <thead>
                                    <tr>
                                        <th>Categoria</th>
                                        <th>Tarifa base</th>
                                        <th>Por km</th>
                                        <th>Mínima</th>
                                        <th>Por minuto</th>
                                        <th>Status</th>
                                        <th>Ações</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map(row => {
                                        const d = defaultOf(row.category_slug);
                                        const cell = (v?: number | null, fallback?: number) =>
                                            money(v) ?? <span className="text-gray-500">{fallback != null ? `R$ ${Number(fallback).toFixed(2)} (padrão)` : 'padrão'}</span>;
                                        return (
                                            <tr key={row.id}>
                                                <td className="font-semibold text-white">{categoryName(row.category_slug)}</td>
                                                <td>{cell(row.base_price, d?.base_price)}</td>
                                                <td>{cell(row.price_km, d?.price_km)}</td>
                                                <td>{cell(row.price_min_fare, d?.price_min_fare)}</td>
                                                <td>{cell(row.price_per_minute, d?.price_per_minute)}</td>
                                                <td>
                                                    <span className={`admin-status-badge ${row.is_active ? 'online' : 'offline'}`}>
                                                        {row.is_active ? 'Ativo' : 'Pausado'}
                                                    </span>
                                                </td>
                                                <td>
                                                    <div className="admin-quick-actions">
                                                        <button className="admin-quick-action-btn" onClick={() => handleToggle(row)} title={row.is_active ? 'Pausar' : 'Ativar'}>
                                                            <span className="material-icons">{row.is_active ? 'pause' : 'play_arrow'}</span>
                                                        </button>
                                                        <button className="admin-quick-action-btn" onClick={() => openEdit(row)} title="Editar">
                                                            <span className="material-icons">edit</span>
                                                        </button>
                                                        <button className="admin-quick-action-btn danger" onClick={() => handleDelete(row)} title="Excluir">
                                                            <span className="material-icons">delete</span>
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </Card>
                ))
            )}

            {showModal && (
                <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" onClick={() => setShowModal(false)}>
                    <Card style={{ maxWidth: '640px', width: '100%', maxHeight: '90vh', overflowY: 'auto' }} onClick={(e: React.MouseEvent) => e.stopPropagation()}>
                        <div className="admin-card-header">
                            <h3 className="admin-card-title">{form.id ? 'Editar preço da cidade' : 'Novo preço por cidade'}</h3>
                            <button onClick={() => setShowModal(false)} className="text-gray-400 hover:text-white">
                                <span className="material-icons">close</span>
                            </button>
                        </div>
                        <div className="admin-card-body space-y-4">
                            <div className="admin-form-group">
                                <label className="admin-form-label">Cidade *</label>
                                <div className="flex gap-2">
                                    <input
                                        type="text"
                                        className="admin-form-input flex-1"
                                        placeholder="Ex: Fortaleza"
                                        value={form.city_name || ''}
                                        onChange={(e) => { setForm({ ...form, city_name: e.target.value, center_lat: undefined, center_lng: undefined }); setFoundAddress(''); }}
                                        onKeyDown={(e) => { if (e.key === 'Enter') searchCity(); }}
                                    />
                                    <Button variant="secondary" onClick={searchCity} disabled={searching}>
                                        <span className="material-icons" style={{ fontSize: 16 }}>search</span>
                                        {searching ? 'Buscando...' : 'Buscar'}
                                    </Button>
                                </div>
                                {form.center_lat != null && form.center_lng != null ? (
                                    <p className="text-xs text-green-400 mt-1">
                                        <span className="material-icons align-middle" style={{ fontSize: 14 }}>check_circle</span>{' '}
                                        {foundAddress || 'Localizada'} ({form.center_lat.toFixed(4)}, {form.center_lng.toFixed(4)})
                                    </p>
                                ) : (
                                    <p className="text-xs text-gray-500 mt-1">Digite o nome e toque em Buscar para achar o centro da cidade.</p>
                                )}
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div className="admin-form-group">
                                    <label className="admin-form-label">Raio coberto (km)</label>
                                    <input
                                        type="number" step="1" min="1" max="200" className="admin-form-input"
                                        value={form.radius_km ?? 20}
                                        onChange={(e) => setForm({ ...form, radius_km: parseFloat(e.target.value) || 0 })}
                                    />
                                </div>
                                <div className="admin-form-group">
                                    <label className="admin-form-label">Categoria *</label>
                                    <select
                                        className="admin-form-input"
                                        value={form.category_slug || ''}
                                        onChange={(e) => setForm({ ...form, category_slug: e.target.value })}
                                        disabled={!!form.id}
                                    >
                                        {categories.map(c => <option key={c.slug} value={c.slug}>{c.name}</option>)}
                                    </select>
                                </div>
                            </div>

                            <div className="border-t border-gray-700 pt-4">
                                <h4 className="text-sm font-semibold text-white mb-1">Preços nesta cidade</h4>
                                <p className="text-xs text-gray-500 mb-3">Deixe em branco o que for igual ao preço padrão da categoria.</p>
                                <div className="admin-tabs mb-4">
                                    {(['standard', 'night', 'dawn'] as Tier[]).map(t => (
                                        <button key={t} type="button" className={`admin-tab ${tier === t ? 'active' : ''}`} onClick={() => setTier(t)}>
                                            {TIER_LABEL[t]}
                                        </button>
                                    ))}
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    {PRICE_FIELDS.map(f => {
                                        const padrao = def ? (def as any)[`${PREFIX[tier]}${f.key}`] ?? (def as any)[f.key] : null;
                                        return (
                                            <div className="admin-form-group" key={f.key}>
                                                <label className="admin-form-label">{f.label}</label>
                                                <input
                                                    type="number" step="0.01" className="admin-form-input"
                                                    placeholder={padrao != null ? `padrão: ${Number(padrao).toFixed(2)}` : 'padrão'}
                                                    value={fieldValue(f.key)}
                                                    onChange={(e) => setField(f.key, e.target.value)}
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                                {tier === 'standard' && (
                                    <div className="admin-form-group mt-3">
                                        <label className="admin-form-label">Distância inicial (km) - tarifa base cobre até este valor</label>
                                        <input
                                            type="number" step="0.1" className="admin-form-input"
                                            placeholder={def ? `padrão: ${def.start_distance_limit}` : 'padrão'}
                                            value={form.start_distance_limit ?? ''}
                                            onChange={(e) => setForm({ ...form, start_distance_limit: e.target.value === '' ? null : parseFloat(e.target.value) })}
                                        />
                                    </div>
                                )}
                            </div>

                            <div className="flex gap-3 pt-4 border-t border-gray-700">
                                <Button variant="secondary" onClick={() => setShowModal(false)} className="flex-1">Cancelar</Button>
                                <Button variant="primary" onClick={handleSave} className="flex-1" disabled={saving}>
                                    {saving ? 'Salvando...' : (form.id ? 'Salvar alterações' : 'Criar')}
                                </Button>
                            </div>
                        </div>
                    </Card>
                </div>
            )}
        </div>
    );
};

export default AdminCityPricingView;
