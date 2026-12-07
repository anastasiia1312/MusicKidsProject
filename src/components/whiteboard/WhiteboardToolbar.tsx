import React, { useEffect, useRef, useState } from 'react';
import {
  Pencil,
  Eraser,
  MousePointer,
  Trash2,
  Check,
  AlertCircle,
  X,
  Music2,
  FileText,
  ChevronDown,
} from 'lucide-react';
import type { WhiteboardTool, MusicTemplateType } from './types';

interface WhiteboardToolbarProps {
  tool: WhiteboardTool;
  onToolChange: (tool: WhiteboardTool) => void;
  color: string;
  onColorChange: (color: string) => void;
  lineWidth: number;
  onLineWidthChange: (width: number) => void;
  onClear: () => void;
  onAddTemplate: (type: MusicTemplateType) => void;
  onClearTemplates: () => void;
  hasSelectedTemplate: boolean;
  onDeleteSelectedTemplate: () => void;
}

const LINE_WIDTH_OPTIONS = [
  { value: 2, label: '2px' },
  { value: 4, label: '4px' },
  { value: 8, label: '8px' },
  { value: 12, label: '12px' },
];

const PRESET_COLORS = [
  { value: '#111827', label: 'Negro' },
  { value: '#ef4444', label: 'Rojo' },
  { value: '#3b82f6', label: 'Azul' },
  { value: '#10b981', label: 'Verde' },
  { value: '#f59e0b', label: 'Amarillo' },
  { value: '#8b5cf6', label: 'Púrpura' },
  { value: '#1e1b4b', label: 'Azul marino' },
];

export const WhiteboardToolbar: React.FC<WhiteboardToolbarProps> = ({
  tool,
  onToolChange,
  color,
  onColorChange,
  lineWidth,
  onLineWidthChange,
  onClear,
  onAddTemplate,
  onClearTemplates,
  hasSelectedTemplate,
  onDeleteSelectedTemplate,
}) => {
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [templatesMenuOpen, setTemplatesMenuOpen] = useState(false);
  const templatesMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!templatesMenuOpen) return;

    const handlePointerDownOutside = (event: PointerEvent) => {
      if (
        templatesMenuRef.current &&
        !templatesMenuRef.current.contains(event.target as Node)
      ) {
        setTemplatesMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTemplatesMenuOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDownOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDownOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [templatesMenuOpen]);

  const handleConfirmClear = () => {
    onClear();
    setShowClearConfirm(false);
  };

  const handleInsertTemplateFromMenu = (type: MusicTemplateType) => {
    onAddTemplate(type);
    setTemplatesMenuOpen(false);
  };

  const handleClearTemplatesFromMenu = () => {
    onClearTemplates();
    setTemplatesMenuOpen(false);
  };

  return (
    <div className="bg-white border-b border-slate-100 select-none relative z-20">
      {/* BARRA COMPACTA MÓVIL (< 1024px) */}
      <div className="lg:hidden flex flex-col gap-2 px-2.5 py-2 sm:px-4 sm:py-2.5">
        {/* Fila 1: Herramientas solo icono + Limpiar + Grosor desplegable */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 sm:gap-1.5">
            {/* Herramienta Lápiz */}
            <button
              id="btn-whiteboard-tool-pen-mobile"
              type="button"
              aria-label="Lápiz para dibujar"
              aria-pressed={tool === 'pen'}
              title="Lápiz"
              onClick={() => onToolChange('pen')}
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                tool === 'pen'
                  ? 'bg-[#4361EE] text-white shadow-sm'
                  : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200/90'
              }`}
            >
              <Pencil className="w-[18px] h-[18px]" />
            </button>

            {/* Herramienta Borrador */}
            <button
              id="btn-whiteboard-tool-eraser-mobile"
              type="button"
              aria-label="Borrador de trazos"
              aria-pressed={tool === 'eraser'}
              title="Borrador"
              onClick={() => onToolChange('eraser')}
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                tool === 'eraser'
                  ? 'bg-[#4361EE] text-white shadow-sm'
                  : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200/90'
              }`}
            >
              <Eraser className="w-[18px] h-[18px]" />
            </button>

            {/* Herramienta Seleccionar */}
            <button
              id="btn-whiteboard-tool-select-mobile"
              type="button"
              aria-label="Seleccionar y mover plantillas"
              aria-pressed={tool === 'select'}
              title="Seleccionar"
              onClick={() => onToolChange('select')}
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                tool === 'select'
                  ? 'bg-[#4361EE] text-white shadow-sm'
                  : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200/90'
              }`}
            >
              <MousePointer className="w-[18px] h-[18px]" />
            </button>

            {/* Limpiar pizarra (dispara confirmación) */}
            <button
              id="btn-whiteboard-clear-mobile"
              type="button"
              aria-label="Limpiar pizarra"
              aria-expanded={showClearConfirm}
              title="Limpiar pizarra"
              onClick={() => setShowClearConfirm((prev) => !prev)}
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                showClearConfirm
                  ? 'bg-rose-50 text-rose-600 border border-rose-300'
                  : 'bg-white hover:bg-rose-50 text-slate-700 hover:text-rose-600 border border-slate-200/90 hover:border-rose-200'
              }`}
            >
              <Trash2 className="w-[18px] h-[18px]" />
            </button>
          </div>

          {/* Selector desplegable compacto de grosor */}
          <div className="relative shrink-0">
            <select
              id="select-stroke-width-mobile"
              aria-label="Grosor de trazo"
              value={lineWidth}
              onChange={(e) => onLineWidthChange(Number(e.target.value))}
              className="appearance-none h-11 pl-3 pr-7 rounded-xl bg-white border border-slate-200/90 text-xs font-bold text-slate-800 shadow-2xs focus:outline-none focus:border-[#00537A] cursor-pointer"
            >
              {LINE_WIDTH_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="w-3.5 h-3.5 text-slate-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"
            />
          </div>
        </div>

        {/* Confirmación inline de limpieza en móvil */}
        {showClearConfirm && (
          <div className="flex items-center justify-between gap-2 bg-red-50 px-2.5 py-1.5 rounded-xl border border-red-200 animate-fadeIn">
            <span className="text-xs text-red-700 font-semibold flex items-center gap-1.5 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">¿Borrar todo?</span>
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                id="btn-confirm-clear-whiteboard-mobile"
                type="button"
                aria-label="Confirmar limpiar pizarra"
                onClick={handleConfirmClear}
                className="min-h-[38px] px-3 py-1 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Sí</span>
              </button>
              <button
                type="button"
                aria-label="Cancelar limpiar pizarra"
                onClick={() => setShowClearConfirm(false)}
                className="min-h-[38px] px-3 py-1 bg-white hover:bg-slate-100 text-slate-600 rounded-lg text-xs font-semibold border border-slate-200 transition cursor-pointer"
              >
                No
              </button>
            </div>
          </div>
        )}

        {/* Fila 2: Menú de acciones de plantillas + Paleta de colores compacta */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          {/* Menú desplegable de acciones: Plantillas musicales (+ Eliminar plantilla si hay selección) */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <div ref={templatesMenuRef} className="relative">
              <button
                id="btn-templates-menu-mobile"
                type="button"
                aria-haspopup="menu"
                aria-expanded={templatesMenuOpen}
                aria-label="Plantillas musicales"
                onClick={() => setTemplatesMenuOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 h-10 px-3 rounded-xl bg-[#F4F8FB] hover:bg-[#E8F3F8] text-[#00537A] border border-slate-200/90 text-xs font-bold transition cursor-pointer shadow-2xs"
              >
                <Music2 className="w-4 h-4 shrink-0" />
                <span>Plantillas musicales</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                    templatesMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {templatesMenuOpen && (
                <div
                  id="mobile-templates-dropdown"
                  role="menu"
                  aria-label="Opciones de plantillas musicales"
                  className="absolute left-0 top-full mt-1.5 w-64 max-w-[calc(100vw-2.5rem)] bg-white rounded-2xl shadow-lg border border-slate-200/90 py-1.5 z-30 animate-fadeIn"
                >
                  <button
                    id="btn-template-staff-mobile"
                    type="button"
                    role="menuitem"
                    onClick={() => handleInsertTemplateFromMenu('music_staff')}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <span className="text-sm leading-none" aria-hidden="true">
                      🎼
                    </span>
                    <span>Pentagrama — 5 líneas</span>
                  </button>

                  <button
                    id="btn-template-ukulele-mobile"
                    type="button"
                    role="menuitem"
                    onClick={() => handleInsertTemplateFromMenu('ukulele_tab')}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <span className="text-sm leading-none" aria-hidden="true">
                      🪕
                    </span>
                    <span>Tablatura ukulele — 4 líneas</span>
                  </button>

                  <button
                    id="btn-template-guitar-mobile"
                    type="button"
                    role="menuitem"
                    onClick={() => handleInsertTemplateFromMenu('guitar_tab')}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <span className="text-sm leading-none" aria-hidden="true">
                      🎸
                    </span>
                    <span>Tablatura guitarra — 6 líneas</span>
                  </button>

                  <div className="my-1 border-t border-slate-100" />

                  <button
                    id="btn-template-blank-mobile"
                    type="button"
                    role="menuitem"
                    onClick={handleClearTemplatesFromMenu}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                    <span>Hoja en blanco</span>
                  </button>
                </div>
              )}
            </div>

            {hasSelectedTemplate && tool === 'select' && (
              <button
                id="btn-delete-selected-template-mobile"
                type="button"
                aria-label="Eliminar plantilla seleccionada"
                onClick={onDeleteSelectedTemplate}
                className="inline-flex items-center gap-1 h-10 px-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold transition cursor-pointer"
              >
                <X className="w-3.5 h-3.5 shrink-0" />
                <span>Eliminar plantilla</span>
              </button>
            )}
          </div>

          {/* Paleta compacta horizontal sin texto "COLOR:" */}
          <div
            className="flex flex-wrap items-center justify-between sm:justify-end gap-0.5 sm:gap-1"
            role="group"
            aria-label="Colores del trazo"
          >
            {PRESET_COLORS.map((c) => {
              const isSelected = color.toLowerCase() === c.value.toLowerCase();
              return (
                <button
                  key={c.value}
                  type="button"
                  aria-label={`Color ${c.label}`}
                  aria-pressed={isSelected}
                  onClick={() => onColorChange(c.value)}
                  className="w-8 h-9 sm:w-9 sm:h-9 rounded-full flex items-center justify-center cursor-pointer"
                >
                  <span
                    className={`w-6 h-6 rounded-full border transition-transform block ${
                      isSelected
                        ? 'scale-110 border-slate-900 ring-2 ring-[#4361EE]/40 ring-offset-1'
                        : 'border-slate-200'
                    }`}
                    style={{ backgroundColor: c.value }}
                  />
                </button>
              );
            })}

            {/* Selector de color personalizado */}
            <label
              aria-label="Color personalizado"
              title="Elegir color personalizado"
              className="w-8 h-9 sm:w-9 sm:h-9 rounded-full flex items-center justify-center cursor-pointer relative"
            >
              <span
                className="w-6 h-6 rounded-full border-2 border-dashed border-slate-400 block shadow-2xs"
                style={{ backgroundColor: color }}
              />
              <input
                id="whiteboard-color-picker-mobile"
                type="color"
                value={color}
                onChange={(e) => onColorChange(e.target.value)}
                className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
              />
            </label>
          </div>
        </div>
      </div>

      {/* BARRA ORIGINAL DE ESCRITORIO (>= 1024px) — 100% intacta */}
      <div className="hidden lg:flex flex-col gap-3 p-3 sm:p-4">
        {/* Fila 1: Herramientas principales de dibujo, grosor, colores y limpiar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {/* Herramienta Lápiz */}
            <button
              id="btn-whiteboard-tool-pen"
              type="button"
              aria-label="Lápiz para dibujar"
              onClick={() => onToolChange('pen')}
              className={`flex items-center gap-2 px-4 py-2 rounded-2xl text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                tool === 'pen'
                  ? 'bg-[#4361EE] text-white shadow-sm'
                  : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200/90'
              }`}
            >
              <Pencil className="w-4 h-4" />
              <span>Lápiz</span>
            </button>

            {/* Herramienta Borrador */}
            <button
              id="btn-whiteboard-tool-eraser"
              type="button"
              aria-label="Borrador de trazos"
              onClick={() => onToolChange('eraser')}
              className={`flex items-center gap-2 px-4 py-2 rounded-2xl text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                tool === 'eraser'
                  ? 'bg-[#4361EE] text-white shadow-sm'
                  : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200/90'
              }`}
            >
              <Eraser className="w-4 h-4" />
              <span>Borrador</span>
            </button>

            {/* Herramienta Seleccionar */}
            <button
              id="btn-whiteboard-tool-select"
              type="button"
              aria-label="Seleccionar y mover plantillas"
              onClick={() => onToolChange('select')}
              className={`flex items-center gap-2 px-4 py-2 rounded-2xl text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                tool === 'select'
                  ? 'bg-[#4361EE] text-white shadow-sm'
                  : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200/90'
              }`}
            >
              <MousePointer className="w-4 h-4" />
              <span>Seleccionar</span>
            </button>

            <div className="h-6 w-px bg-slate-200 mx-1 hidden md:block" />

            {/* Selector de Grosor */}
            <div className="flex items-center gap-1.5 py-1 px-2 rounded-2xl bg-white border border-slate-200/90">
              <span className="text-[11px] font-bold text-slate-400 uppercase px-1">
                GROSOR:
              </span>
              {LINE_WIDTH_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  id={`btn-stroke-width-${opt.value}`}
                  type="button"
                  aria-label={`Grosor de trazo ${opt.label}`}
                  onClick={() => onLineWidthChange(opt.value)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-xl transition-all cursor-pointer ${
                    lineWidth === opt.value
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="h-6 w-px bg-slate-200 mx-1 hidden lg:block" />

            {/* Selector de Color */}
            <div className="flex items-center gap-1.5 py-1 px-2.5 rounded-2xl bg-white border border-slate-200/90">
              <span className="text-[11px] font-bold text-slate-400 uppercase mr-1">
                COLOR:
              </span>
              <div className="flex items-center gap-1.5">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    aria-label={`Color ${c.label}`}
                    onClick={() => onColorChange(c.value)}
                    className={`w-5 h-5 rounded-full border transition-transform cursor-pointer ${
                      color.toLowerCase() === c.value.toLowerCase()
                        ? 'scale-125 border-slate-900 ring-2 ring-indigo-200'
                        : 'border-slate-200 hover:scale-110'
                    }`}
                    style={{ backgroundColor: c.value }}
                  />
                ))}

                {/* Input color nativo */}
                <label
                  aria-label="Color personalizado"
                  className="w-5 h-5 rounded-full border border-slate-300 cursor-pointer overflow-hidden relative ml-0.5 flex items-center justify-center hover:scale-110 transition-transform"
                  style={{ backgroundColor: color }}
                  title="Elegir color personalizado"
                >
                  <input
                    id="whiteboard-color-picker"
                    type="color"
                    value={color}
                    onChange={(e) => onColorChange(e.target.value)}
                    className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Acciones de eliminación y limpieza */}
          <div className="flex items-center gap-2">
            {/* Botón eliminar plantilla seleccionada */}
            {hasSelectedTemplate && tool === 'select' && (
              <button
                id="btn-delete-selected-template"
                type="button"
                aria-label="Eliminar plantilla seleccionada"
                onClick={onDeleteSelectedTemplate}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold transition cursor-pointer"
              >
                <X className="w-4 h-4" />
                <span>Eliminar plantilla</span>
              </button>
            )}

            {/* Botón limpiar pizarra con confirmación */}
            {showClearConfirm ? (
              <div className="flex items-center gap-1.5 bg-red-50 p-1.5 rounded-2xl border border-red-200 animate-fadeIn">
                <span className="text-xs text-red-700 font-semibold px-2 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  ¿Borrar todo?
                </span>
                <button
                  id="btn-confirm-clear-whiteboard"
                  type="button"
                  aria-label="Confirmar limpiar pizarra"
                  onClick={handleConfirmClear}
                  className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Sí</span>
                </button>
                <button
                  type="button"
                  aria-label="Cancelar limpiar pizarra"
                  onClick={() => setShowClearConfirm(false)}
                  className="px-3 py-1 bg-white hover:bg-slate-100 text-slate-600 rounded-xl text-xs font-semibold border border-slate-200 transition cursor-pointer"
                >
                  No
                </button>
              </div>
            ) : (
              <button
                id="btn-whiteboard-clear"
                type="button"
                aria-label="Limpiar pizarra"
                onClick={() => setShowClearConfirm(true)}
                className="flex items-center gap-2 px-4 py-2 rounded-2xl bg-white hover:bg-rose-50 text-slate-700 hover:text-rose-600 border border-slate-200/90 hover:border-rose-200 text-xs sm:text-sm font-semibold transition cursor-pointer"
              >
                <Trash2 className="w-4 h-4 text-slate-500" />
                <span>Limpiar</span>
              </button>
            )}
          </div>
        </div>

        {/* Fila 2: Plantillas musicales */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2 select-none">
          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-bold text-[#00537A] mr-1 shrink-0">
            <Music2 className="w-4 h-4 text-[#00537A]" />
            <span>Plantillas musicales:</span>
          </div>

          {/* Pentagrama — 5 líneas */}
          <button
            id="btn-template-staff"
            type="button"
            aria-label="Insertar Pentagrama — 5 líneas"
            onClick={() => onAddTemplate('music_staff')}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-2xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-200/90 text-xs sm:text-sm font-medium transition cursor-pointer shadow-2xs"
          >
            <span className="text-sm">🎼</span>
            <span>Pentagrama — 5 líneas</span>
          </button>

          {/* Tablatura ukulele — 4 líneas */}
          <button
            id="btn-template-ukulele"
            type="button"
            aria-label="Insertar Tablatura ukulele — 4 líneas"
            onClick={() => onAddTemplate('ukulele_tab')}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-2xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-200/90 text-xs sm:text-sm font-medium transition cursor-pointer shadow-2xs"
          >
            <span className="text-sm">🪕</span>
            <span>Tablatura ukulele — 4 líneas</span>
          </button>

          {/* Tablatura guitarra — 6 líneas */}
          <button
            id="btn-template-guitar"
            type="button"
            aria-label="Insertar Tablatura guitarra — 6 líneas"
            onClick={() => onAddTemplate('guitar_tab')}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-2xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-200/90 text-xs sm:text-sm font-medium transition cursor-pointer shadow-2xs"
          >
            <span className="text-sm">🎸</span>
            <span>Tablatura guitarra — 6 líneas</span>
          </button>

          {/* Hoja en blanco */}
          <button
            id="btn-template-blank"
            type="button"
            aria-label="Hoja en blanco (quitar plantillas)"
            onClick={onClearTemplates}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-2xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-200/90 text-xs sm:text-sm font-medium transition cursor-pointer shadow-2xs"
          >
            <FileText className="w-3.5 h-3.5 text-slate-500" />
            <span>Hoja en blanco</span>
          </button>
        </div>
      </div>
    </div>
  );
};

