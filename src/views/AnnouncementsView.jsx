import React, { useMemo, useState, useEffect, useCallback, memo } from 'react';
import { useTextoRebotado } from '@nucleo/hooks/useBusqueda';
import useBorrador from '@nucleo/hooks/useBorrador';
import { loadDraft, saveDraft } from '@nucleo/utils/draftUtils';
import SegmentedControl from '../components/common/SegmentedControl';
import Notice from '../components/common/Notice';
import Button from '../components/common/Button';
import ViewTabBar from '../components/common/ViewTabBar';
import { usePestanaEnUrl } from '../plataforma/usePestanaEnUrl';
import Switch from '../components/common/Switch';
import Badge from '../components/common/Badge';
import {
  Megaphone, Send, Trash2, Globe, Building2,
  Users, User, Target, X, Search, Plus, CheckCircle2,
  Archive, Eye, AlertCircle, PartyPopper, ChevronLeft, ChevronRight, Clock, Flame, Pencil, Save, CalendarClock, Power, Timer
} from 'lucide-react';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import ConfirmModal from '../components/common/ConfirmModal';
import { tokenMatch, smartFilter } from '@nucleo/utils/searchUtils';
import AlertModal from '../components/common/AlertModal';
import GlassViewLayout from '../components/GlassViewLayout';
import LiquidDatePicker from '../components/common/LiquidDatePicker';
import LiquidSelect from '../components/common/LiquidSelect';
import SearchInput from '../components/common/SearchInput';
import { useToastStore } from '@nucleo/store/toastStore';
import { useAuth } from '@nucleo/context/AuthContext';
import PortalInput from '../components/common/PortalInput';
import TablePagination from '../components/common/TablePagination';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { EmptyState } from '../components/common/StateViews';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { fechaTexto } from '@nucleo/utils/fecha';
import { avisoConLectura, seccionDeAviso } from '@nucleo/utils/avisosInternos';
import ContenidoDeAviso from '../components/common/ContenidoDeAviso';
import EditorDeAviso from '../components/avisos/EditorDeAviso';
import VistaPreviaDeAviso from '../components/avisos/VistaPreviaDeAviso';
import { bloquesDe, textoDe, textoPlanoDe, problemaDe } from '@nucleo/utils/contenidoDeAviso';

import TituloDeSeccion from '../components/common/TituloDeSeccion';
// Las pestañas viven acá arriba y no en línea dentro del JSX: `usePestanaEnUrl`
// necesita la lista para validar el `?tab=` que llegue por la dirección. El
// contador de programados se le pega al vuelo — es un rótulo, no otra pestaña.
const ANNOUNCEMENT_TABS = [
  { key: 'ACTIVE',    label: 'Activos'     },
  { key: 'SCHEDULED', label: 'Programados', icon: CalendarClock },
  { key: 'ARCHIVED',  label: 'Archivo'     },
];


// ============================================================================
// 🚀 COMPONENTE DE TARJETA OPTIMIZADO (Liquidglass DNA)
// ============================================================================
const AnnouncementCard = memo(({ ann, onArchive, onDelete, onViewDetail, onEdit, isEditingThis, canEdit = false }) => {
  const renderBadge = () => {
    switch (ann.badgeType) {
      case 'GLOBAL': return <Badge variant="info" icon={Globe}>{ann.badgeText}</Badge>;
      case 'BRANCH': return <Badge variant="success" icon={Building2}>{ann.badgeText}</Badge>;
      case 'ROLE': return <Badge variant="chart-3" icon={Users}>{ann.badgeText}</Badge>;
      case 'EMPLOYEE': return <Badge variant="chart-4" icon={User}>{ann.badgeText}</Badge>;
      default: return null;
    }
  };

  const isScheduled = ann.scheduledFor && new Date(ann.scheduledFor) > new Date();

  return (
    <div
      data-surface="card"
                    data-tono={isEditingThis ? 'warning' : ann.priority === 'URGENT' ? 'danger' : undefined}
                    className={`p-6 flex flex-col gap-4 transition-all duration-[var(--dur-lento)] ease-[var(--ease-spring)] group relative transform-gpu ${
                        isEditingThis ? 'animate-subtle-shake z-base'
                        : ann.isCompleted ? 'opacity-80 hover:opacity-100'
                        : isScheduled ? 'border-chart-3/30 shadow-[var(--shadow-glow-chart-3-lg)] bg-chart-3/10' : ''
                    }`}
    >
      <div className={`absolute top-5 right-5 flex items-center gap-2 transition-opacity duration-[var(--dur-lento)] ease-[var(--ease-spring)] ${isEditingThis ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'}`}>
        {canEdit && !ann.isCompleted && (
          <>
            {ann.readIds.length === 0 && (
              <Button
                  icon={Pencil}
                  iconOnly
                  size="sm"
                  tone="warning"
                  soft
                  onClick={() => onEdit(ann)}
                  title="Editar aviso"
              />
            )}
            <Button variant="secondary" icon={Archive} title="Archivar aviso" iconOnly onClick={() => onArchive(ann.id)} />
          </>
        )}
        {canEdit && ann.readIds.length === 0 && (
          <Button variant="destructive" icon={Trash2} title="Eliminar aviso" iconOnly onClick={() => onDelete(ann)} />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {isScheduled && (
          <Badge variant="chart-3" icon={Timer}>Programado</Badge>
        )}
        {!isScheduled && ann.priority === 'URGENT' && (
          <Badge variant="danger" tone="solid" icon={Flame}>Urgente</Badge>
        )}

        {renderBadge()}

        <Badge uppercase={false}>#{String(ann.id).slice(-5).toUpperCase()}</Badge>
        {ann.isCompleted && (
          <Badge icon={Archive}>Archivado</Badge>
        )}
      </div>

      <div className="pr-20">
        <h4 className="font-black text-content text-title-sm leading-tight mb-2 tracking-tight flex items-center gap-2">
          {ann.title}
          {ann.editedAt && <Badge variant="warning" size="sm">Editado</Badge>}
        </h4>
        <ContenidoDeAviso aviso={ann} tamano="grande" className="text-content-2 font-medium" />
      </div>

      <div className="mt-2 space-y-2">
        <div className={`flex justify-between items-end text-caption font-black uppercase tracking-widest ${ann.priority === 'URGENT' && !isScheduled ? 'text-danger' : 'text-content-3'}`}>
          <span>{isScheduled ? 'Progreso Bloqueado' : 'Progreso de Lectura'}</span>
          <span className={ann.priority === 'URGENT' && ann.readPercentage < 100 && !isScheduled ? 'text-danger' : ann.readPercentage === 100 ? 'text-success' : isScheduled ? 'text-chart-3-text' : 'text-brand-text'}>
            {ann.readPercentage}%
          </span>
        </div>
        <div data-surface={ann.priority === 'URGENT' && !isScheduled ? undefined : 'card'} className={`w-full rounded-full h-2.5 overflow-hidden border ${ann.priority === 'URGENT' && !isScheduled ? 'bg-danger/10 border-danger/30' : ''}`}>
          <div
            className={`h-full rounded-full transition-all duration-[var(--dur-lento)] ease-[var(--ease-spring)] shadow-sm ${ann.priority === 'URGENT' && ann.readPercentage < 100 && !isScheduled ? 'bg-danger' : ann.readPercentage === 100 ? 'bg-success' : isScheduled ? 'bg-chart-3' : 'bg-brand'}`}
            style={{ width: `${ann.readPercentage}%` }}
          ></div>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between pt-4 border-t border-border-card gap-4">
        {/* El color codificaba el ESTADO de lectura (urgente sin leer, completo,
            programado). Con `tone` + `soft` eso sigue dicho por el canónico, sin
            reescribir el borde y el relleno de cada caso. */}
        <Button
          variant="secondary"
          tone={ann.priority === 'URGENT' && ann.readPercentage < 100 && !isScheduled ? 'danger'
              : ann.readIds.length >= ann.totalExpected && ann.totalExpected > 0 && !isScheduled ? 'success'
              : isScheduled ? 'chart-3' : null}
          soft
          className="w-full sm:w-auto"
          disabled={isScheduled}
          icon={isScheduled ? CalendarClock : ann.readIds.length >= ann.totalExpected && ann.totalExpected > 0 ? CheckCircle2 : Eye}
          onClick={() => onViewDetail(ann)}
        >
          {isScheduled ? `0 / ${ann.totalExpected} (En espera)` : `Ver Detalle (${ann.readIds.length}/${ann.totalExpected})`}
        </Button>

        <div className="flex flex-col items-end">
          {isScheduled ? (
            <p className="text-label text-chart-3-text font-black tracking-widest uppercase flex items-center gap-1.5">
              <CalendarClock size={12} /> Para: {fechaTexto(ann.scheduledFor)}
            </p>
          ) : (
            <p className="text-label text-content-3 font-black tracking-widest uppercase flex items-center gap-1.5">
              <Clock size={12} /> {fechaTexto(ann.date)}
            </p>
          )}
        </div>
      </div>
    </div>
  );
});

// ============================================================================
// VISTA PRINCIPAL
// ============================================================================
const EMPTY_ANNOUNCEMENTS = [];

const SIEMPRE = () => true;

const AnnouncementsView = ({ openModal }) => {
  const storeAnnouncements = useStaff(state => state.announcements);
  const announcements = storeAnnouncements || EMPTY_ANNOUNCEMENTS;
  
  // 🚨 NUEVO: Extraemos fetchInitialData para poder recargar desde la DB
  const branches = useStaff(state => state.branches);
  const employees = useStaff(state => state.employees);
  const roles = useStaff(state => state.roles);
  const createAnnouncement = useStaff(state => state.createAnnouncement);
  const updateAnnouncement = useStaff(state => state.updateAnnouncement);
  const deleteAnnouncement = useStaff(state => state.deleteAnnouncement);
  const archiveAnnouncement = useStaff(state => state.archiveAnnouncement);
  const fetchInitialData = useStaff(state => state.fetchInitialData);
  const { user, hasPermission, getScope } = useAuth();
  const canEdit = hasPermission('announcements', 'can_edit');
  // BRANCH scope: el usuario solo puede dirigir avisos a su propia sucursal
  const annScope = getScope('announcements');
  const isBranchScoped = annScope === 'BRANCH';

  const [editingAnnId, setEditingAnnId] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState({ isOpen: false, annId: null });
  const [archiveDialog, setArchiveDialog] = useState({ isOpen: false, annId: null });
  const [alertDialog, setAlertDialog] = useState({ isOpen: false, title: '', message: '' });

  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [targetType, setTargetType] = useState(() => isBranchScoped ? 'BRANCH' : 'GLOBAL');
  const [targetValue, setTargetValue] = useState(() => isBranchScoped ? String(user?.branchId || '') : '');
  const [selectedEmployees, setSelectedEmployees] = useState([]);
  const [empSearch, setEmpSearch] = useState('');
  const [priority, setPriority] = useState('NORMAL');
  // Fijo en pantalla (2026-12-18): viene marcado; urgente obliga fijo.
  const [fijo, setFijo] = useState(true);
  // Las fotos del aviso en el orden en que se subieron: `[foto N]` = fotos[N-1].
  const [fotos, setFotos] = useState([]);
  // Los documentos (memorándum, circular…), igual: `[documento N]` = documentos[N-1].
  const [documentos, setDocumentos] = useState([]);
  const [modoVista, setModoVista] = useState('escritorio');

  const [publishImmediately, setPublishImmediately] = useState(true);
  const [scheduledDate, setScheduledDate] = useState('');

  const [listTab, setListTab] = usePestanaEnUrl(ANNOUNCEMENT_TABS, 'ACTIVE'); 
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [announcementSearch, setAnnouncementSearch] = useState('');
  const debouncedSearchTerm = useTextoRebotado(announcementSearch);

  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 5;

  // El aviso nuevo se guarda solo: si hay que actualizar la página o la sesión
  // se cierra, vuelve entero, también a quién va dirigido.
  const loEscrito = useMemo(() => ({ title, message, targetType, targetValue, selectedEmployees, priority, fijo, fotos, documentos, publishImmediately, scheduledDate }),
    [title, message, targetType, targetValue, selectedEmployees, priority, fijo, fotos, documentos, publishImmediately, scheduledDate]);
  const claveDelNuevo = user?.id ? `aviso-nuevo-${user.id}` : null;
  const { recuperado, descartar: descartarBorrador } = useBorrador(editingAnnId ? null : claveDelNuevo, loEscrito, { vale: SIEMPRE });
  const reponer = useCallback((b) => {
    setTitle(b.title); setMessage(b.message);
    if (!isBranchScoped) { setTargetType(b.targetType); setTargetValue(b.targetValue); setSelectedEmployees(b.selectedEmployees); }
    setPriority(b.priority); setFijo(b.fijo); setFotos(b.fotos); setDocumentos(b.documentos);
    setPublishImmediately(b.publishImmediately); setScheduledDate(b.scheduledDate);
  }, [isBranchScoped]);
  const [repuesto, setRepuesto] = useState(false);
  if (!repuesto) {
    setRepuesto(true);
    if (recuperado?.title || recuperado?.message) reponer(recuperado);
  }

  // Tras crear, editar, archivar o borrar un aviso, el store emite
  // «force-history-refresh»: se recargan los datos y se vuelve a Activos.
  useEffect(() => {
    const alRefrescar = async () => {
      if (fetchInitialData) {
         await fetchInitialData();
         setListTab('ACTIVE');
         setCurrentPage(1);
      }
    };
    window.addEventListener('force-history-refresh', alRefrescar);
    return () => window.removeEventListener('force-history-refresh', alRefrescar);
  }, [fetchInitialData, setListTab]);


  useEffect(() => {
    setCurrentPage(1);
  }, [listTab, debouncedSearchTerm]);

  const handleCancelEdit = useCallback(() => {
    setError('');
    setEditingAnnId(null);
    setTitle('');
    setMessage('');
    setTargetType(isBranchScoped ? 'BRANCH' : 'GLOBAL');
    setTargetValue(isBranchScoped ? String(user?.branchId || '') : '');
    setSelectedEmployees([]);
    setPriority('NORMAL');
    setFijo(true);
    setFotos([]);
    setDocumentos([]);
    setPublishImmediately(true);
    setScheduledDate('');
    // Al salir de editar otro aviso vuelve el nuevo que estaba a medio escribir.
    const nuevo = claveDelNuevo ? loadDraft(claveDelNuevo) : null;
    if (nuevo?.title || nuevo?.message) reponer(nuevo);
  }, [isBranchScoped, user?.branchId, claveDelNuevo, reponer]);

  // Contrato estándar de todo buscador toggleable (DESIGN.md §24): Escape
  // cierra Y limpia; click afuera cierra SOLO si está vacío.

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && editingAnnId) handleCancelEdit();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editingAnnId, handleCancelEdit]);

  const branchNameById = useMemo(() => {
    const m = new Map();
    (branches || []).forEach((b) => m.set(String(b.id), b.name));
    return m;
  }, [branches]);

  const employeesById = useMemo(() => {
    const m = new Map();
    (employees || []).forEach((e) => m.set(String(e.id), e));
    return m;
  }, [employees]);

  const uniqueRoles = useMemo(() => {
    return (roles || []).map(r => r.name).sort();
  }, [roles]);

  const targetTypes = useMemo(() => [
    { id: 'GLOBAL', label: 'Todos' },
    { id: 'BRANCH', label: 'Sucursal' },
    { id: 'ROLE', label: 'Cargo' },
    { id: 'EMPLOYEE', label: 'Personal' },
  ], []);


  const handleEditClick = useCallback((ann) => {
    setError('');
    if (ann.readIds?.length > 0) {
      setAlertDialog({
        isOpen: true,
        title: 'Operación bloqueada',
        message: 'Ya alguien leyó este aviso y no se puede editar. Archívalo y crea uno nuevo.'
      });
      return;
    }

    if (!editingAnnId && claveDelNuevo) saveDraft(claveDelNuevo, loEscrito);
    setEditingAnnId(ann.id);
    setTitle(ann.title);
    // Con formato se abre en el editor nuevo: sus marcas, no el texto plano
    // (si no, guardar borraría el formato).
    if (ann.contenido?.length) {
      const { texto, fotos: rutas, documentos: docs } = textoDe(ann.contenido);
      setMessage(texto);
      setFotos(rutas);
      setDocumentos(docs);
    } else {
      setMessage(ann.message);
      setFotos([]);
      setDocumentos([]);
    }
    setFijo(ann.fijo !== false || ann.priority === 'URGENT');
    setTargetType(ann.targetType);
    setTargetValue(ann.targetType !== 'EMPLOYEE' ? ann.targetValue : '');
    setSelectedEmployees(ann.targetType === 'EMPLOYEE' ? ann.targetValue : []);
    setPriority(ann.priority);
    
    if (ann.scheduledFor && new Date(ann.scheduledFor) > new Date()) {
      setPublishImmediately(false);
      setScheduledDate(ann.scheduledFor.split('T')[0]); 
    } else {
      setPublishImmediately(true);
      setScheduledDate('');
    }

    setListTab(ann.scheduledFor && new Date(ann.scheduledFor) > new Date() ? 'SCHEDULED' : 'ACTIVE');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [setListTab, editingAnnId, claveDelNuevo, loEscrito]);

  // Lo que se va a guardar y lo que pinta la vista previa salen de lo mismo.
  const contenido = useMemo(() => bloquesDe(message, fotos, documentos), [message, fotos, documentos]);
  const fijoEfectivo = priority === 'URGENT' ? true : fijo;
  const avisoEnBorrador = useMemo(() => ({
    title: title.trim(), message: contenido ? textoPlanoDe(contenido) : message, contenido, priority, fijo: fijoEfectivo,
    targetType: isBranchScoped ? 'BRANCH' : targetType, targetValue: isBranchScoped ? String(user?.branchId || '') : targetValue,
    date: new Date().toISOString(), metadata: null,
  }), [title, message, contenido, priority, fijoEfectivo, isBranchScoped, targetType, targetValue, user?.branchId]);
  const componiendo = Boolean(editingAnnId || title.trim() || message.trim());

  const handlePublish = async (e) => {
    e.preventDefault();
    setError('');

    if (!title.trim() || !message.trim()) {
      setError('El aviso necesita título y mensaje.'); return;
    }
    const problema = problemaDe(contenido);
    if (problema) { setError(problema); return; }
    if (targetType === 'BRANCH' && !targetValue) {
      setError('Selecciona a qué sucursal quieres enviarle el aviso.'); return;
    }
    if (targetType === 'ROLE' && !targetValue) {
      setError('Elige a qué cargo va el aviso.'); return;
    }
    if (targetType === 'EMPLOYEE' && selectedEmployees.length === 0) {
      setError('No has seleccionado a nadie. Elige al menos a una persona.'); return;
    }

    if (!publishImmediately) {
      if (!scheduledDate) {
        setError('Si no lo publicas ahora, elige una fecha.'); 
        return;
      }
      
      const [year, month, day] = scheduledDate.split('-');
      const selected = new Date(year, month - 1, day, 0, 0, 0, 0); 
      
      const today = new Date();
      today.setHours(0, 0, 0, 0); 
      
      if (selected <= today) {
        setError('La fecha tiene que ser desde mañana. Para hoy, usa «Publicar de inmediato».'); 
        return;
      }
    }

    const effectiveTargetType  = isBranchScoped ? 'BRANCH' : targetType;
    const effectiveTargetValue = isBranchScoped ? String(user?.branchId) : (targetType === 'EMPLOYEE' ? selectedEmployees.map(String) : String(targetValue));
    
    let finalScheduledFor = null;
    if (!publishImmediately && scheduledDate) {
      const [year, month, day] = scheduledDate.split('-');
      const sDate = new Date(year, month - 1, day, 0, 0, 0, 0); 
      finalScheduledFor = sDate.toISOString();
    }
    setIsSubmitting(true);

    try {
      if (editingAnnId) {
        const updatePayload = {
          title: title.trim(),
          // Con `contenido` la base reescribe `message` con el texto plano.
          message: contenido ? textoPlanoDe(contenido) : message.trim(),
          contenido,
          fijo: fijoEfectivo,
          targetType: effectiveTargetType,
          targetValue: effectiveTargetValue,
          priority,
          scheduledFor: finalScheduledFor,
          editedAt: new Date().toISOString()
        };
        await updateAnnouncement(editingAnnId, updatePayload, {});
        useToastStore.getState().showToast('Aviso actualizado', 'Cambios guardados.', 'success');
        if (finalScheduledFor && new Date(finalScheduledFor) > new Date()) {
          setListTab('SCHEDULED');
        }
      } else {
        await createAnnouncement({
          title: title.trim(),
          message: contenido ? textoPlanoDe(contenido) : message.trim(),
          contenido,
          fijo: fijoEfectivo,
          targetType: effectiveTargetType,
          targetValue: effectiveTargetValue,
          priority,
          scheduledFor: finalScheduledFor
        });
        useToastStore.getState().showToast(
          finalScheduledFor ? 'Aviso Programado' : 'Aviso enviado',
          finalScheduledFor ? `Se mostrará a partir del ${fechaTexto(finalScheduledFor)}.` : 'El aviso ya está en las pantallas de tu equipo. 🚀',
          'success'
        );
        if (finalScheduledFor && new Date(finalScheduledFor) > new Date()) {
          setListTab('SCHEDULED');
        } else {
          setListTab('ACTIVE');
        }
      }
      descartarBorrador();
      handleCancelEdit();
    } catch (err) {
      setError(mensajeAmigable(err, `No se pudo ${editingAnnId ? 'actualizar' : 'publicar'} el aviso. Intenta de nuevo.`));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleArchiveCallback = useCallback((id) => {
    setError(''); setArchiveDialog({ isOpen: true, annId: id });
  }, []);

  const executeArchive = async () => {
    if (!archiveDialog.annId) return;
    setIsSubmitting(true);
    try {
      await archiveAnnouncement(archiveDialog.annId);
      setArchiveDialog({ isOpen: false, annId: null });
      useToastStore.getState().showToast('Aviso archivado', 'Ya no se muestra.', 'success');
    } catch (err) {
      useToastStore.getState().showToast('No se archivó', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
      setArchiveDialog({ isOpen: false, annId: null });
    } finally { setIsSubmitting(false); }
  };

  const handleDeleteCallback = useCallback((ann) => {
    setError('');
    if (ann.readIds?.length > 0) {
      setAlertDialog({ isOpen: true, title: 'Operación bloqueada', message: 'Alguien ya leyó este aviso y no se puede eliminar. Archívalo.' });
      return;
    }
    setConfirmDialog({ isOpen: true, annId: ann.id });
  }, []);

  const executeDelete = async () => {
    if (!confirmDialog.annId) return;
    setIsSubmitting(true);
    try {
      await deleteAnnouncement(confirmDialog.annId);
      if (editingAnnId === confirmDialog.annId) handleCancelEdit();
      setConfirmDialog({ isOpen: false, annId: null });
      useToastStore.getState().showToast('Aviso Eliminado', 'El aviso fue borrado permanentemente.', 'success');
    } catch (err) {
      useToastStore.getState().showToast('No se eliminó', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
      setConfirmDialog({ isOpen: false, annId: null });
    } finally { setIsSubmitting(false); }
  };

  const handleViewDetailCallback = useCallback((ann) => {
    if (openModal) openModal('viewAnnouncementReaders', { announcement: ann });
  }, [openModal]);

  const addEmployee = (id) => {
    const sid = String(id);
    setSelectedEmployees((prev) => (prev.includes(sid) ? prev : [...prev, sid]));
    setEmpSearch('');
  };

  const removeEmployee = (id) => {
    const sid = String(id);
    setSelectedEmployees((prev) => prev.filter((empId) => empId !== sid));
  };

  // Lectura y destino de cada aviso: `avisoConLectura` (núcleo).
  const processedAnnouncements = useMemo(() => (announcements || []).map((ann) => avisoConLectura(ann, employees, branchNameById)), [announcements, employees, branchNameById]);

  // 🚨 LÓGICA DE SEPARACIÓN EN PESTAÑAS MEJORADA
  const currentListRaw = useMemo(() => {
    const now = new Date();

    // La pestaña de cada aviso: `seccionDeAviso` (núcleo).
    const baseList = processedAnnouncements.filter((a) => seccionDeAviso(a, now) === (listTab === 'ARCHIVED' || listTab === 'SCHEDULED' ? listTab : 'ACTIVE'));

    const branchFiltered = isBranchScoped && user?.branchId
        ? baseList.filter(a =>
              a.targetType === 'GLOBAL' ||
              (a.targetType === 'BRANCH' && String(a.targetValue) === String(user.branchId))
          )
        : baseList;

    if (!debouncedSearchTerm.trim()) return { list: branchFiltered, isAnnFuzzy: false };

    const { results, isFuzzy } = smartFilter(debouncedSearchTerm, branchFiltered, a => [
        a.title, a.message, a.badgeText,
        ...(Array.isArray(a.audience) ? a.audience.map(e => e.name) : []),
    ]);
    return { list: results, isAnnFuzzy: isFuzzy };
  }, [processedAnnouncements, listTab, debouncedSearchTerm, isBranchScoped, user?.branchId]);
  const { list: currentList, isAnnFuzzy } = currentListRaw;

  const totalItems = currentList.length;
  const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;

  const paginatedList = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return currentList.slice(startIndex, startIndex + itemsPerPage);
  }, [currentList, currentPage]);

  const filteredEmployeeSearch = useMemo(() => {
    if (!empSearch.trim()) return [];
    return (employees || [])
      .filter((e) => e?.name && tokenMatch(empSearch, e.name))
      .filter((e) => !selectedEmployees.includes(String(e.id)))
      .slice(0, 30);
  }, [empSearch, employees, selectedEmployees]);

  const scheduledCount = useMemo(() => {
      const now = new Date();
      return processedAnnouncements.filter(a => !a.isCompleted && a.scheduledFor && new Date(a.scheduledFor) > now).length;
  }, [processedAnnouncements]);

  // D3.9 (2026-07-27): barra reescrita a mano → canónico. El contador de
  // programados viaja en el label del tab, que es donde el canónico lo espera.
  const renderFiltersContent = () => (
    <ViewTabBar
      tabs={ANNOUNCEMENT_TABS.map(t => t.key === 'SCHEDULED' && scheduledCount > 0
        ? { ...t, label: `Programados · ${scheduledCount}` }
        : t)}
      activeTab={listTab}
      onTabChange={setListTab}
      searchValue={announcementSearch}
      onSearchChange={setAnnouncementSearch}
      placeholder="Buscar en avisos, sucursales o cargos..."
    />
  );

  return (
    <>
      <style>{`@keyframes subtle-shake { 0%, 100% { transform: rotate(0deg) scale(1.01); } 25% { transform: rotate(-0.5deg) scale(1.01); } 75% { transform: rotate(0.5deg) scale(1.01); } } .animate-subtle-shake { animation: subtle-shake 0.4s ease-in-out infinite; }`}</style>
      <ConfirmModal isOpen={confirmDialog.isOpen} onClose={() => setConfirmDialog({ isOpen: false, annId: null })} onConfirm={executeDelete} title="¿Eliminar este aviso?" message="El aviso se borra para siempre, con sus estadísticas." confirmText="Sí, Eliminar" isProcessing={isSubmitting} isDestructive={true} />
      <ConfirmModal isOpen={archiveDialog.isOpen} onClose={() => setArchiveDialog({ isOpen: false, annId: null })} onConfirm={executeArchive} title="¿Archivar aviso?" message="El aviso pasa a Archivo y deja de verse en los marcadores." confirmText="Sí, Archivar" isProcessing={isSubmitting} isDestructive={false} />
      <AlertModal isOpen={alertDialog.isOpen} onClose={() => setAlertDialog({ isOpen: false, title: '', message: '' })} title={alertDialog.title} message={alertDialog.message} type="error" />

      <GlassViewLayout icon={Megaphone} title="Gestión de avisos" filtersContent={renderFiltersContent()} transparentBody={true} fixedScrollMode={true}>
        <div className="flex flex-col lg:flex-row items-start gap-6 lg:gap-8 px-2 lg:px-0 w-full lg:h-[calc(100vh-230px)]">

          {/* SIN `transform-gpu`: ancestro de la tarjeta del formulario, y un
              ancestro con transform apaga su `backdrop-filter`. Mismo caso que
              el panel de Roles (2026-08-09). */}
          <div className="w-full lg:w-[400px] xl:w-[450px] shrink-0 lg:h-full lg:overflow-y-auto scrollbar-hide pb-8 group/panel transition-all duration-[var(--dur-lento)] ease-[var(--ease-spring)] z-sidebar">
            <div data-surface="card" className={`p-6 md:p-8 transition-all duration-[var(--dur-lento)] ease-[var(--ease-spring)] relative overflow-visible ${editingAnnId ? 'bg-surface-card border border-warning/40 shadow-[var(--shadow-glass-4)]' : 'border border-border-card shadow-[var(--shadow-glass-3)] hover:shadow-[var(--shadow-glass-5)]'}`}>              
            <div className="flex justify-between items-center mb-6">
                <TituloDeSeccion nivel="tarjeta" className="flex items-center gap-2">
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-white shadow-sm ${editingAnnId ? 'bg-warning-solid' : 'bg-brand'}`}>
                    {editingAnnId ? <Pencil size={16} strokeWidth={2.5} /> : <Target size={16} strokeWidth={2.5} />}
                  </div>
                  <span className="font-black uppercase tracking-tight ml-1">{editingAnnId ? 'Editar Aviso' : 'Nuevo Aviso'}</span>
                </TituloDeSeccion>
                {editingAnnId && (
                  <Button variant="secondary" icon={X} onClick={handleCancelEdit}>Cancelar</Button>
                )}
              </div>

              <form onSubmit={handlePublish} className="space-y-5 relative z-base">
                <div>
                  <label className={rotuloCampo('text-content-3')}>Nivel de Prioridad</label>
                  {/* 2026-07-27: eran dos <button> con `priority === X ? activo :
                      inactivo`, que es exactamente un SegmentedControl. Los había
                      dejado fuera creyendo que eran otro control por ir a dos
                      columnas — pero eso es layout, no concepto. */}
                  <SegmentedControl
                    layout="block"
                    label="Nivel de prioridad"
                    value={priority}
                    onChange={setPriority}
                    options={[
                      { value: 'NORMAL', label: 'Normal',  icon: Megaphone },
                      { value: 'URGENT', label: 'Urgente', icon: Flame, tone: 'danger' },
                    ]}
                  />
                </div>

                <PortalInput
                      label="Título del Mensaje" name="aviso-titulo"
                      placeholder="Ej: Mantenimiento de servidores..."
                      value={title} onChange={(e) => setTitle(e.target.value)}
                      readOnly={isSubmitting}
                      hasError={!!error && !title.trim()}
                  />

                <div>
                  <label className={rotuloCampo('text-content-3')}>Contenido</label>
                  <EditorDeAviso texto={message} onTexto={setMessage} fotos={fotos} onFotos={setFotos}
                    documentos={documentos} onDocumentos={setDocumentos}
                    employeeId={user?.id} disabled={isSubmitting} />
                </div>

                <div className="flex items-start justify-between gap-3 pl-1">
                  <div className="min-w-0">
                    <p className="text-body-sm font-semibold text-content-2">Fijo en pantalla</p>
                    <p className="text-caption text-content-3">
                      {priority === 'URGENT' ? 'Un aviso urgente siempre sale en pantalla.'
                        : fijoEfectivo ? 'Sale en pantalla completa hasta que le den «Entendido».' : 'Sólo llega a la campana y a Mis avisos.'}
                    </p>
                  </div>
                  <Switch checked={fijoEfectivo} onChange={setFijo} size="sm" label="Fijo en pantalla"
                    disabled={isSubmitting || priority === 'URGENT'} />
                </div>

                <div className="pt-3 border-t border-border-card">
                  {isBranchScoped ? (
                    <div className="flex items-center gap-2 px-1 py-2 mb-1">
                      <Building2 size={14} className="text-success shrink-0" />
                      <span className="text-label font-bold text-content-2">Dirigido a tu sucursal</span>
                    </div>
                  ) : (
                    <>
                      <label className={rotuloCampo('text-content-3')}>¿A quién va dirigido?</label>
                      <div className="flex items-center gap-1 bg-surface-card-hover/40 p-1.5 rounded-full border border-divider shadow-[var(--shadow-shine)] mb-4">
                        <SegmentedControl
                            disabled={isSubmitting}
                            options={targetTypes.map(t => ({ value: t.id, label: t.label, icon: t.icon }))}
                            value={targetType}
                            onChange={id => { setTargetType(id); setTargetValue(''); }}
                            label="Destinatarios" />
                      </div>
                      {targetType === 'BRANCH' && (
                        <LiquidSelect
                          value={targetValue}
                          onChange={setTargetValue}
                          options={(branches || []).map((b) => ({ value: b.id, label: b.name }))}
                          placeholder="-- Seleccionar sucursal --"
                          disabled={isSubmitting}
                          clearable={false}
                        />
                      )}
                      {targetType === 'ROLE' && (
                        <LiquidSelect
                          value={targetValue}
                          onChange={setTargetValue}
                          options={uniqueRoles.map((r) => ({ value: r, label: r }))}
                          placeholder="-- Seleccionar cargo --"
                          disabled={isSubmitting}
                          clearable={false}
                        />
                      )}
                  {targetType === 'EMPLOYEE' && (
                    <div className="space-y-3">
                      {selectedEmployees.length > 0 && (
                        <div data-surface="card" className="flex flex-wrap gap-1.5 p-3">
                          {selectedEmployees.map((id) => (
                            <div key={id} className="flex items-center gap-1.5 bg-brand/10 text-brand-text px-2.5 py-1.5 rounded-lg text-label font-bold border border-brand/20 hover:scale-105">
                              <span>{employeesById.get(String(id))?.name || 'Empleado'}</span>
                              <Button variant="ghost" icon={X} disabled={isSubmitting} iconOnly onClick={() => removeEmployee(id)} />
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="relative">
                        <SearchInput value={empSearch} onChange={setEmpSearch} placeholder="Buscar persona por nombre..." disabled={isSubmitting} />
                        {empSearch.trim() && (
                          <div data-surface="dropdown" className="absolute z-content w-full mt-2 max-h-60 overflow-y-auto p-1">
                            {filteredEmployeeSearch.length ? filteredEmployeeSearch.map((emp) => (<Button  onClick={() => addEmployee(emp.id)}><p className="text-body font-bold text-content-2">{shortEmployeeName(emp)}</p><Plus size={14} className="text-brand-text" /></Button>)) : <div className="p-3 text-body-sm text-content-3 font-bold text-center">Sin resultados.</div>}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                    </>
                  )}
                </div>

                <div className="pt-3 border-t border-border-card">
                   <div className="flex items-center justify-between mb-3 pl-1">
                      <label className={rotuloCampo('text-content-3')}><span className="flex items-center gap-1.5"><CalendarClock size={14} /> ¿Cuándo se publica?</span></label>
                      <Switch
                        checked={publishImmediately}
                        onChange={setPublishImmediately}
                        variant="success"
                        size="sm"
                        label="Publicar de inmediato"
                      />
                   </div>
                   
                   <div inert={publishImmediately ? true : undefined} className={`transition-all duration-[var(--dur-slow)] overflow-hidden ${publishImmediately ? 'h-0 opacity-0' : 'h-[60px] opacity-100 mt-2'}`}>
                       <div data-surface="input" className="px-3 py-2 flex items-center">
                          <LiquidDatePicker 
                              value={scheduledDate}
                              onChange={setScheduledDate}
                              />
                       </div>
                   </div>
                   {publishImmediately && (
                      <p className="text-caption text-success-text font-bold mt-1 ml-1 flex items-center gap-1">
                        <Power size={10} /> Se mostrará en los marcadores inmediatamente
                      </p>
                   )}
                </div>

                {/* Junto al botón: arriba del formulario no se veía en un monitor de sucursal. */}
                {error && <Notice variant="warning" icon={AlertCircle} className="animate-in fade-in slide-in-from-bottom-2">{error}</Notice>}

                <Button
                  type="submit"
                  size="lg"
                  className="w-full mt-2"
                  loading={isSubmitting}
                  disabled={!canEdit}
                  tone={editingAnnId ? 'warning' : null}
                  icon={editingAnnId ? Save : publishImmediately ? Send : CalendarClock}
                >
                  {isSubmitting ? 'Procesando...' : editingAnnId ? 'Guardar Cambios' : publishImmediately ? 'Publicar Aviso' : 'Programar Aviso'}
                </Button>
              </form>
            </div>
          </div>

          <div className="flex-1 flex flex-col min-w-0 w-full overflow-y-auto overscroll-contain pb-32 scrollbar-hide lg:h-[100dvh] lg:-mt-[180px] xl:-mt-[200px] lg:pt-[180px] xl:pt-[200px] pointer-events-auto">
            <div className="space-y-5 flex-1 pt-4 px-3 md:px-4">
              {componiendo && (
                <div data-surface="card" className="p-4 md:p-5">
                  <VistaPreviaDeAviso aviso={avisoEnBorrador} modo={modoVista} onModo={setModoVista} />
                </div>
              )}
              {paginatedList.length === 0 ? (
                <EmptyState className="h-full"
                  icon={announcementSearch ? Search : listTab === 'ACTIVE' ? CheckCircle2 : listTab === 'SCHEDULED' ? CalendarClock : Archive}
                  glowClass={announcementSearch ? 'bg-brand' : listTab === 'ACTIVE' ? 'bg-success' : listTab === 'SCHEDULED' ? 'bg-chart-3' : 'bg-content-3'}
                  iconClass={announcementSearch ? 'text-brand-text' : listTab === 'ACTIVE' ? 'text-success' : listTab === 'SCHEDULED' ? 'text-chart-3-text' : 'text-content-3'}
                  title={announcementSearch ? 'Sin resultados' : listTab === 'ACTIVE' ? 'Todo está al día' : listTab === 'SCHEDULED' ? 'Sin programaciones' : 'Archivo vacío'}
                  subtitle={announcementSearch ? 'No encontramos avisos con esa búsqueda.' : listTab === 'ACTIVE' ? 'No hay avisos activos.' : listTab === 'SCHEDULED' ? 'No tienes avisos esperando para publicarse en el futuro.' : 'Aquí aparecerán los avisos que ya cumplieron su ciclo.'} />
              ) : (
                <>
                {isAnnFuzzy && debouncedSearchTerm && (
                  <Notice variant="warning" icon={Search}>
                            Sin coincidencias exactas para &ldquo;{debouncedSearchTerm}&rdquo;. Estos se parecen.
                        </Notice>
                )}
                {paginatedList.map((ann, i) => (
                  <div key={ann.id} className="animate-stagger-child" style={{ '--stagger-delay': `${Math.min(i, 7) * 45}ms` }}>
                    <AnnouncementCard ann={ann} onArchive={handleArchiveCallback} onDelete={handleDeleteCallback} onViewDetail={handleViewDetailCallback} onEdit={() => editingAnnId === ann.id ? handleCancelEdit() : handleEditClick(ann)} isEditingThis={editingAnnId === ann.id} canEdit={canEdit} />
                  </div>
                ))}
                </>
              )}
            </div>

            {/* §17.2: "nunca escribir la paginación a mano". Escrita a mano no
                traía <nav>, ni aria-live en el rango, ni el rango mismo — solo
                "Pág 1 de 4", que dice dónde estás pero no cuántos hay. */}
            {totalPages > 1 && (
              <div className="pt-6 mt-2 border-t border-divider shrink-0 px-3 md:px-4">
                <TablePagination
                  page={currentPage}
                  totalPages={totalPages}
                  onPageChange={setCurrentPage}
                  pageSize={itemsPerPage}
                  total={totalItems}
                  unit="avisos"
                />
              </div>
            )}
          </div>
        </div>
      </GlassViewLayout>
    </>
  );
};

export default AnnouncementsView;