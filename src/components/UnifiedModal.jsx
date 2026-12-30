import React, { Suspense, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { horarioIncompleto, horarioCruzaMedianoche } from '@nucleo/utils/edicionDeSucursal';
import Button from './common/Button';
import {
    X, ClipboardList, Building2, BookOpen, Save, AlertCircle, ShieldCheck, Scale, Zap, Clock, Star, FilePlus, Settings, Sparkles, UserPlus,
    User, Briefcase, CreditCard, CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, Palmtree, DollarSign, Pencil, Truck, Contact, GraduationCap, KeyRound
} from 'lucide-react';
import { motivoPasantiaIncompleta, TIPO_FICHA_PRACTICANTE } from '@nucleo/utils/practicanteFormulario';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import LiquidModal from "./common/LiquidModal";
import Notice from './common/Notice';
import AvatarConEstado from './common/AvatarConEstado';
import { useToastStore } from '@nucleo/store/toastStore';
import { LoadingState } from './common/StateViews';
import useMontadoParaSalida from '../plataforma/useMontadoParaSalida';
import { irAlCampo } from '../plataforma/irAlCampo';
import AvisoDeFalta from './common/AvisoDeFalta';
import { mensajeAmigable, mensajeConPrefijo, mensajeSiHay } from '@nucleo/utils/errorMessages';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fetchCredenciales } from '@nucleo/data/employees';
import { CATEGORIAS_DOCUMENTO } from './common/catalogos/constantes';
import { clearDraft } from '@nucleo/utils/draftUtils';
import useBorrador from '@nucleo/hooks/useBorrador';
import AvisoDeBorrador from './common/AvisoDeBorrador';
import { SENSITIVE_FIELDS } from '@nucleo/store/utils';
import { subirArchivo } from '@nucleo/utils/storageFiles';
import { analizarDocumento } from '@nucleo/data/ia';
import { problemaDelPago, registroDelPago } from '@nucleo/utils/pagoDeSucursal';
import { ajustesConDocumentoPropio, documentoPropio, fechaLeidaQueSeAplica, problemaDelDocumentoPropio, rutaDelDocumentoPropio } from '@nucleo/utils/papelesDeSucursal';
import { hoySV } from '@nucleo/utils/fecha';
import { faltaParaRecontratar, datosDeRecontratacion, faltaParaIngreso, textoDeIngresoAutorizado, vacacionEnCurso, contratoVencido } from '@nucleo/utils/reingresoYRecontratacion';

// -------------------------
// CARGA DIFERIDA
// -------------------------
const FormAuditDetail = React.lazy(() => import('./forms/FormAuditDetail'));
const FormNovedad = React.lazy(() => import('./forms/FormNovedad'));
const FormUploadOnly = React.lazy(() => import('./forms/FormUploadOnly'));
const FormDispositivos = React.lazy(() => import('./forms/FormDispositivos'));
const FormSucursal = React.lazy(() => import('./forms/FormSucursal'));

// 🚨 FORMULARIOS DE EMPLEADO
const FormEmpleadoNuevo = React.lazy(() => import('./forms/EmployeeFormModal'));
const FormRehireEmployee = React.lazy(() => import('./forms/FormRehireEmployee'));
const FormVacationRecall = React.lazy(() => import('./forms/FormVacationRecall'));

const FormRoleEmployees = React.lazy(() => import('./forms/FormRoleEmployees'));
const FormAnnouncements = React.lazy(() => import('./forms/FormAnnouncements'));
const FormSrsPermit = React.lazy(() => import('./forms/FormSrsPermit'));
const FormPharmacyRegent = React.lazy(() => import('./forms/FormPharmacyRegent'));
const FormPharmacovigilance = React.lazy(() => import('./forms/FormPharmacovigilance'));
const FormNursingRegents = React.lazy(() => import('./forms/FormNursingRegents'));
const FormBranchEmployees = React.lazy(() => import('./forms/FormBranchEmployees'));
const FormDocumentViewer = React.lazy(() => import('./forms/FormDocumentViewer'));
const FormPurchaseDteViewer = React.lazy(() => import('./forms/FormPurchaseDteViewer'));
const FormSalesDteViewer = React.lazy(() => import('./forms/FormSalesDteViewer'));
const FormServicePayment = React.lazy(() => import('./forms/FormServicePayment'));
const FormRegisterPayment = React.lazy(() => import('./forms/FormRegisterPayment'));
const FormLeadership = React.lazy(() => import('./forms/FormLeadership'));
const FormAddCustomDocument = React.lazy(() => import('./forms/FormAddCustomDocument'));
const FormWfmAnalytics = React.lazy(() => import('./forms/FormWfmAnalytics'));
const FormSetPassword = React.lazy(() => import('./forms/FormSetPassword'));
const FormEditContact = React.lazy(() => import('./forms/FormEditContact'));
const FormProveedorDetail = React.lazy(() => import('./forms/FormProveedorDetail'));
const FormClienteDetail = React.lazy(() => import('./forms/FormClienteDetail'));
const FormNewPayrollPeriod = React.lazy(() => import('./forms/FormNewPayrollPeriod'));
const FormEditPayrollEntry = React.lazy(() => import('./forms/FormEditPayrollEntry'));

const HIDES_HEADER = new Set(["viewRoleEmployees", "viewAnnouncementReaders", "viewDocument", "viewPurchaseDte", "viewSalesDte"]);
const HIDES_FOOTER = new Set(["viewWfmAnalytics", "viewRoleEmployees", "viewAnnouncementReaders", "viewBranchEmployees", "viewDocument", "viewAuditDetail", "manageKiosks", "setEmployeePassword", "editContact", "viewPurchaseDte", "viewSalesDte", "editProveedor", "editCliente"]);
const BRANCH_ACTIONS = new Set(["newBranch", "editBranch", "editBranchHorarios", "editBranchLegal", "editBranchInmueble", "editBranchServicios", "editSrsPermit", "editPharmacyRegent", "editPharmacovigilance", "editNursingRegents", "manageService"]);
const SHIELD_ICONS = new Set(["editSrsPermit", "editPharmacyRegent", "editPharmacovigilance", "editNursingRegents", "manageService"]);

// El ícono y el tono del encabezado por tipo. Era una cadena de `if` que
// devolvía una baldosa escrita a mano en cada rama; ahora la baldosa la dibuja
// `LiquidModal.Header` y acá sólo se dice cuál.
const ICONO_DEL_MODAL = {
    newBranch: [Building2, 'brand'], editBranch: [Building2, 'brand'],
    editBranchInmueble: [Building2, 'brand'], viewBranchEmployees: [Building2, 'brand'],
    newEmployee: [UserPlus, 'brand'], editEmployee: [UserPlus, 'brand'],
    rehireEmployee: [RefreshCw, 'success'],
    vacationRecall: [Palmtree, 'warning'],
    editBranchLegal: [Scale, 'success'],
    editBranchServicios: [Zap, 'warning'],
    editBranchHorarios: [Clock, 'brand'],
    editBranchLeadership: [Star, 'warning'],
    addCustomDocument: [FilePlus, 'brand'], editCustomDocument: [FilePlus, 'brand'],
    newPayrollPeriod: [DollarSign, 'brand'],
    editPayrollEntry: [Pencil, 'warning'],
    editProveedor: [Truck, 'brand'],
    editCliente: [Contact, 'brand'],
};
const iconoDelTipo = (type) => {
    if (SHIELD_ICONS.has(type)) return { icono: ShieldCheck, tono: 'success' };
    const [icono, tono] = ICONO_DEL_MODAL[type] || [Settings, 'neutral'];
    return { icono, tono };
};

const BRANCH_SUBTITLES = new Set(["newBranch", "editBranch", "editBranchHorarios", "editBranchLegal", "editBranchInmueble", "editBranchServicios", "editSrsPermit", "editPharmacyRegent", "editPharmacovigilance", "editNursingRegents", "manageService", "editBranchLeadership", "addCustomDocument", "editCustomDocument"]);

/* Únicos campos que BLOQUEAN el guardado del empleado.
 *
 * Lo que falta y NO bloquea no desaparece: sale en «Información Pendiente» del
 * propio formulario y en el listado de personal, con su numeral del Art. 23
 * (`faltantesDelExpediente`, en `src/utils/expediente.js`). Son dos preguntas
 * distintas a propósito — **guardar** mira si lo escrito está bien escrito;
 * **pendiente** mira si lo que la ley pide está presente— y un expediente puede
 * guardarse perfecto y estar incompleto, que es el estado normal el día que
 * entra alguien.
 *
 * Misma función para validar en el submit y para deshabilitar el botón, así el
 * estado del botón nunca miente sobre lo que va a pasar al apretarlo.
 *
 * ── Sucursal y cargo dejaron de bloquear (2026-08-28) ─────────────────────
 *
 * Pedido del usuario, y es la continuación de lo que ya se había hecho en
 * `isFormFullyValid` el 26-ago: ahí la regla pasó a «vacío se guarda, mal
 * escrito no» y esta función quedó sin actualizar, así que el alta seguía
 * exigiendo media ficha mientras la edición no. Los dos son datos del Art. 23
 * —cargo es el nº3 y área de trabajo el nº6— pero eso los hace **pendientes**,
 * no impedimentos: exigirlos para poder anotar a alguien es
 * [[feedback_una_verificacion_que_traba_la_accion_no_se_hace]], y el atajo que
 * produce es elegir cualquier cargo con tal de guardar — que es peor que
 * dejarlo vacío, porque un cargo inventado nadie lo vuelve a mirar.
 *
 * La base los acepta nulos y `addEmployee` ya los manda como `null`;
 * `assertHeadcountAvailable` sale temprano sin cargo. O sea que no había nada
 * técnico que lo pidiera: era sólo esta línea.
 *
 * El DUI SÍ sigue bloqueando: el usuario no lo levantó, y el Art. 23 nº2 lo
 * pide como identificación de quien firma.
 */
const getEmployeeValidationError = (formData, type) => {
    if (type === 'newEmployee') {
        if (!formData?.first_names?.trim() || !formData?.last_names?.trim() || !formData?.code?.trim()) {
            return "Faltan campos obligatorios: Nombres, Apellidos o Código.";
        }
        // Art. 23.2 Código de Trabajo: DUI obligatorio en el contrato — salvo
        // menores de edad (no se tramita antes de los 18 en El Salvador), a
        // quienes se les acepta un documento alterno (partida de nacimiento,
        // carné de minoridad) en su lugar.
        let isMinor = false;
        if (formData?.birth_date) {
            const bd = new Date(`${formData.birth_date}T00:00:00`);
            if (!isNaN(bd.getTime())) {
                const today = new Date();
                let age = today.getFullYear() - bd.getFullYear();
                const m = today.getMonth() - bd.getMonth();
                if (m < 0 || (m === 0 && today.getDate() < bd.getDate())) age--;
                isMinor = age < 18;
            }
        }
        if (isMinor ? !formData?.alt_identity_document?.trim() : !formData?.dui?.trim()) {
            return isMinor
                ? "Falta el Documento de Identidad Alternativo (el empleado es menor de edad)."
                : "El DUI es obligatorio (Art. 23.2 Código de Trabajo).";
        }
        if (formData?.contract_type === 'TEMPORAL' && (!formData?.contract_temporal_legal_basis || !formData?.contract_temporal_reason?.trim())) {
            return "Falta la Base Legal y/o el Motivo Concreto del contrato Temporal (Art. 25).";
        }
        return motivoDeLaPasantia(formData);
    }
    if (type === 'editEmployee') {
        if (!formData?.first_names?.trim() || !formData?.last_names?.trim()) {
            return "Los Nombres y Apellidos son obligatorios.";
        }
        if (!formData?.code?.trim()) {
            return "Falta el código. Es el que usa el carné para entrar.";
        }
        // Misma regla que el alta: pasar un contrato a Temporal al editar
        // también exige su base legal y su motivo (Art. 25).
        if (formData?.contract_type === 'TEMPORAL' && (!formData?.contract_temporal_legal_basis || !formData?.contract_temporal_reason?.trim())) {
            return "Falta la Base Legal y/o el Motivo Concreto del contrato Temporal (Art. 25).";
        }
        return motivoDeLaPasantia(formData);
    }
    return null;
};

// El campo del error de arriba, en el mismo orden (2026-11-14): el aviso del
// pie lleva hasta él. `null` si el error no tiene un control (la pasantía).
const campoDelErrorDeEmpleado = (formData, type) => {
    if (type !== 'newEmployee' && type !== 'editEmployee') return null;
    if (!formData?.first_names?.trim()) return 'first_names';
    if (!formData?.last_names?.trim()) return 'last_names';
    if (!formData?.code?.trim()) return 'code';
    if (type === 'newEmployee') {
        if (!formData?.dui?.trim() && !formData?.alt_identity_document?.trim()) return formData?.alt_identity_document !== undefined ? 'alt_identity_document' : 'dui';
    }
    if (formData?.contract_type === 'TEMPORAL') {
        if (!formData?.contract_temporal_legal_basis) return 'contract_type';
        if (!formData?.contract_temporal_reason?.trim()) return 'contract_temporal_reason';
    }
    return null;
};

// El practicante (2026-11-03): su ficha es la de empleado, y además la
// pasantía tiene que estar completa —institución, tutor, fechas, convenio—
// porque sin eso no se puede escribir su fila de `practicantes`.
function motivoDeLaPasantia(formData) {
    if (formData?.tipo_ficha !== TIPO_FICHA_PRACTICANTE) return null;
    return motivoPasantiaIncompleta(formData, formData.pasantia || {}, {
        tieneConvenio: !!(formData.pasantia_convenio_file || formData.pasantia_convenio_url),
    });
}

const UnifiedModal = ({ isOpen, onClose, type, formData, setFormData, handleSubmit, activeEmployee, setView, setActiveEmployee: setGlobalActiveEmployee }) => {

    /* ── Los dos ALTAS de este modal se guardan solas ────────────────────────
     *
     * `formData` vive en `App.jsx` y lo comparten los doce tipos de este modal,
     * así que el borrador se enciende ACÁ, que es donde se sabe cuál es el tipo.
     *
     * Sólo dos lo llevan, y los dos son un ALTA:
     *   · `newEvent` — una novedad del empleado (traslado, ascenso, incapacidad,
     *     permiso, salida…). NO cuando se está EDITANDO una ya registrada
     *     (`_editingEventId`): ahí la fila de la base es la verdad.
     *   · `rehireEmployee` — la recontratación.
     *
     * **La clave lleva el id de la persona.** Los dos modales abren con la ficha
     * de alguien: una clave única repoblaría la novedad de Ana sobre el
     * expediente de Luis, y eso escribe un evento en el legajo equivocado.
     *
     * Lo que NO se guarda: el archivo adjunto (`file`) —un `File` no se
     * serializa— y los campos de `SENSITIVE_FIELDS`, porque una novedad de
     * salario lleva el monto y `localStorage` sobrevive al cierre de sesión.
     * Es la misma regla que el alta de empleado. */
    const idSujeto = formData?.employeeId ?? formData?.id ?? null;
    /* La ficha de sucursal es larga y se EDITA, así que va por el otro camino:
     * guarda igual, pero al reabrir OFRECE recuperar en vez de reponer sola
     * (`AvisoDeBorrador`). El razonamiento de arriba —«la fila de la base es la
     * verdad»— sigue siendo correcto y por eso no se toca: reponer sobre un
     * registro vivo puede escribir datos viejos encima de lo que otra persona
     * cambió en el medio. Lo que no hacía falta era, además, PERDER lo escrito
     * cuando la sesión se cierra sola a los 5 minutos.
     *
     * Las seis pestañas comparten un `formData` que vive en `App.jsx`, así que
     * la clave es una sola por sucursal y no una por pestaña: quien empezó por
     * «Inmueble» y siguió por «Legal» escribió UN formulario. */
    const claveBorrador =
        (type === 'newEvent' && !formData?._editingEventId && idSujeto) ? `novedad_${idSujeto}`
      : (type === 'rehireEmployee' && idSujeto)                        ? `recontratacion_${idSujeto}`
      : (BRANCH_ACTIONS.has(type) && idSujeto)                         ? `sucursal_${idSujeto}`
      : (type === 'editPayrollEntry' && idSujeto)                      ? `planilla_${idSujeto}`
      : null;

    // Editar OFRECE; dar de alta REPONE. Es la única diferencia entre los dos
    // caminos, y es la que decide si se puede pisar algo.
    //
    // La entrada de planilla va por el mismo camino que la sucursal, y con más
    // motivo: es un renglón de dinero que alguien ya calculó, así que reponerlo
    // solo con lo que quedó a medias sería escribir un monto viejo sobre uno
    // corregido.
    const borradorSeOfrece = BRANCH_ACTIONS.has(type) || type === 'editPayrollEntry';

    const borradorSeguro = useMemo(() => {
        if (!claveBorrador || !formData) return null;
        const limpio = { ...formData };
        delete limpio.file;
        delete limpio.photoPreview;
        for (const campo of SENSITIVE_FIELDS) delete limpio[campo];
        return limpio;
    }, [claveBorrador, formData]);

    const { recuperado: borrador, cuando: borradorCuando, descartar: descartarBorrador } =
        useBorrador(claveBorrador, borradorSeguro, { activo: isOpen && !!claveBorrador });
    const [ofrecido, setOfrecido] = useState(null);

    const repuesto = useRef(null);
    useEffect(() => {
        if (!isOpen || !claveBorrador) { repuesto.current = null; return; }
        if (repuesto.current === claveBorrador || !borrador) return;
        repuesto.current = claveBorrador;
        // El que se OFRECE no se aplica acá: espera a que alguien lo acepte.
        if (borradorSeOfrece) return;
        // Lo abierto MANDA sobre lo guardado: quien abrió el modal eligió a la
        // persona y, en una novedad, a veces también el tipo. El borrador sólo
        // rellena lo que la apertura no trajo.
        setFormData(prev => ({ ...borrador, ...prev }));
    }, [isOpen, claveBorrador, borrador, borradorSeOfrece, setFormData]);

    // Al cerrar el modal —o al abrir el de OTRA sucursal— el ofrecimiento
    // vuelve a estar en pie: si no, tomar una decisión en una ficha la daría por
    // tomada en la siguiente.
    useEffect(() => { setOfrecido(null); }, [claveBorrador, isOpen]);

    /* Aceptar el ofrecimiento. Se aplica con la MISMA regla que la reposición
     * automática —lo abierto manda sobre lo guardado— para que las dos hagan lo
     * mismo con los campos que la apertura ya trajo (el id de la sucursal, por
     * ejemplo, que no puede venir de un borrador). */
    // Al EDITAR (lo único que ofrece), recuperar es justamente que lo escrito
    // gane sobre lo abierto: con `{ ...borrador, ...prev }` la ficha abierta
    // —que trae TODAS las claves de la sucursal— pisaba el borrador entero, y
    // aceptar no recuperaba nada (auditoría 2026-10-29). Lo que la apertura
    // fija y no puede venir de un borrador —el id del sujeto— se conserva.
    const recuperarBorrador = useCallback(() => {
        if (borrador) setFormData(prev => ({
            ...prev, ...borrador,
            ...(prev?.id !== undefined ? { id: prev.id } : {}),
            ...(prev?.employeeId !== undefined ? { employeeId: prev.employeeId } : {}),
        }));
        setOfrecido('recuperado');
    }, [borrador, setFormData]);

    const descartarOfrecimiento = useCallback(() => {
        descartarBorrador();
        setOfrecido('descartado');
    }, [descartarBorrador]);

    // Se ofrece una vez por apertura, y sólo si hay algo que ofrecer.
    const hayQueOfrecer = borradorSeOfrece && !!borrador && !ofrecido;
    const montadoParaSalida = useMontadoParaSalida(isOpen);

    const { branches, roles, updateBranch, addBranch } = useStaff();

    const [validationError, setValidationError] = useState(null);
    const [isSaving, setIsSaving] = useState(false);
    const [isFormValid, setIsFormValid] = useState(true);
    /* Por qué NO se puede guardar, dicho por el formulario.
     *
     * Antes el botón se apagaba con un texto genérico —«completa los campos
     * marcados como Requerido»— y eso falla justo cuando más hace falta: el
     * usuario se topó con que, al leer su DUI, el portal completó solo el
     * departamento y desde ahí no pudo guardar. Lo que faltaba era el MUNICIPIO,
     * que nadie había tocado y que no está marcado como requerido en ninguna
     * parte. «No me dejaba ni me decía el porqué.»
     *
     * Un botón apagado que no dice qué falta es indistinguible de uno roto, y
     * peor todavía cuando la condición la creó el portal solo. */
    const [motivoNoGuardable, setMotivoNoGuardable] = useState(null);
    // El campo al que pertenece ese motivo (sólo las novedades lo dicen): el
    // aviso del pie se vuelve un botón que lleva hasta él (2026-11-14).
    const [campoNoGuardable, setCampoNoGuardable] = useState(null);
    // La ficha del empleado tiene cuatro pestañas: el campo puede estar en
    // otra, así que el formulario da su propio navegador (cambia de pestaña).
    const [irAlCampoDelForm, setIrAlCampoDelForm] = useState(null);
    const [empActiveTab, setEmpActiveTab] = useState('personal');
    const scrollRef = useRef(null);

    useEffect(() => {
        setValidationError(null);
        setIsSaving(false);
        setIsFormValid(true);
        setMotivoNoGuardable(null);
        setCampoNoGuardable(null);
        setIrAlCampoDelForm(null);
        setEmpActiveTab('personal');
    }, [type, isOpen]);

    // El practicante usa las mismas cuatro pestañas, con lo que de verdad
    // tienen para él: su práctica en lugar del contrato, y sólo el acceso al
    // portal en lugar de la nómina.
    const esFichaDePracticante = formData?.tipo_ficha === TIPO_FICHA_PRACTICANTE;
    const EMP_STEPS = [
        { key: 'personal',    label: 'Personal',    icon: User },
        esFichaDePracticante
            ? { key: 'laboral', label: 'Práctica',  icon: GraduationCap }
            : { key: 'laboral', label: 'Contrato',  icon: Briefcase },
        esFichaDePracticante
            ? { key: 'nomina',  label: 'Acceso',    icon: KeyRound }
            : { key: 'nomina',  label: 'Nómina',    icon: CreditCard },
        { key: 'documentos',  label: 'Documentos',  icon: FilePlus },
    ];
    const empStepCompletion = useMemo(() => ({
        personal: !!(formData?.first_names?.trim() && formData?.last_names?.trim()),
        laboral:  !!(formData?.branch_id && formData?.role_id),
        nomina:   formData?.tipo_ficha === TIPO_FICHA_PRACTICANTE ? !!formData?.username : !!(formData?.isss_number || formData?.afp_number || formData?.bank_name),
        documentos: !!(formData?.employee_documents?.length > 0),
    }), [formData?.first_names, formData?.last_names, formData?.branch_id, formData?.role_id, formData?.isss_number, formData?.afp_number, formData?.bank_name, formData?.employee_documents, formData?.tipo_ficha, formData?.username]);

    useEffect(() => {
        if (validationError && scrollRef.current) {
            scrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
        }
    }, [validationError]);

    const getModalSize = () => {
        switch (type) {
            case "uploadDocument": return "max-w-md";
            case "manageKiosks": return "max-w-lg";
            case "viewAuditDetail": return "max-w-4xl";
            case "viewRoleEmployees":
            case "viewBranchEmployees": return "max-w-2xl";
            case "viewDocument": return "max-w-6xl";
            case "viewPurchaseDte": return "max-w-6xl";
            case "viewSalesDte": return "max-w-6xl";
            case "newEmployee":
            case "editEmployee": return "max-w-4xl";
            case "rehireEmployee": return "max-w-2xl";
            case "vacationRecall": return "max-w-lg";
            case "newBranch":
            case "editBranch":
            case "editBranchLegal":
            case "editBranchInmueble":
            case "editBranchServicios": return "max-w-4xl";
            case "editBranchHorarios": return "max-w-4xl";
            case "editSrsPermit":
            case "editPharmacyRegent":
            case "editPharmacovigilance":
            case "editNursingRegents": return "max-w-2xl";
            case "manageService": return "max-w-2xl";
            case "registerPayment": return "max-w-lg";
            case "editBranchLeadership": return "max-w-4xl";
            case "addCustomDocument":
            case "editCustomDocument": return "max-w-md";
            case "viewWfmAnalytics": return "max-w-4xl";
            case "setEmployeePassword": return "max-w-sm";
            case "editContact": return "max-w-sm";
            case "newPayrollPeriod": return "max-w-md";
            case "editPayrollEntry": return "max-w-2xl";
            case "editProveedor": return "max-w-4xl";
            case "editCliente": return "max-w-4xl";
            default: return "max-w-lg";
        }
    };

    const getModalTitle = () => {
        switch (type) {
            case "viewAuditDetail": return "Detalle de auditoría";
            case "manageKiosks": return "Marcadores de la sucursal";
            case "newEmployee": return esFichaDePracticante ? "Nuevo practicante" : "Nuevo empleado";
            case "editEmployee": return esFichaDePracticante ? "Actualizar practicante" : "Actualizar información";
            case "rehireEmployee": return contratoVencido(formData) ? "Contrato nuevo" : "Recontratación";
            case "vacationRecall": return "Ingreso en vacaciones";
            case "newBranch": return "Nueva sucursal";
            case "editBranch": return "Configuración general";
            case "editBranchHorarios": return "Horarios de atención";
            case "editBranchLegal": return "Configuración legal";
            case "editBranchInmueble": return "Gestión del inmueble";
            case "editBranchServicios": return "Servicios básicos";
            case "editSrsPermit": return "Permiso SRS";
            case "editPharmacyRegent": return "Regencia farmacéutica";
            case "editPharmacovigilance": return "Farmacovigilancia";
            case "editNursingRegents": return "Regencia de enfermería";
            case "editBranchLeadership": return `Asignar ${formData?.targetRole || 'jefatura'}`;
            case "viewBranchEmployees": return "Personal asignado";
            case "viewDocument": return formData?.title || "Documento";
            case "manageService": return "Configurar servicio o gasto";
            case "registerPayment": return "Registrar pago real";
            case "addCustomDocument": return "Nuevo documento";
            case "editCustomDocument": return "Actualizar documento";
            case "viewWfmAnalytics": return "Monitor de ventas";
            case "setEmployeePassword": return "Establecer contraseña";
            case "editContact": return "Editar perfil";
            case "newPayrollPeriod": return "Nueva quincena";
            case "editPayrollEntry": return "Editar entrada";
            case "editProveedor": return formData?.nombre || "Detalle del proveedor";
            case "editCliente": return formData?.nombre || "Datos del cliente";
            default: return "Gestión administrativa";
        }
    };

    const getModalSubtitle = () => {
        if (type === "manageKiosks") return formData?.name;
        if (type === "newEmployee") return null;
        if (type === "editEmployee") return formData?.name || "Empleado";
        if (type === "rehireEmployee") return formData?.name || "Empleado";
        if (type === "vacationRecall") return shortEmployeeName(formData?.employee);
        if (type === "viewBranchEmployees") return `Sucursal: ${formData?.name || formData?.branchName || 'sin nombre'}`;
        if (type === "editBranchLeadership") return `Sucursal: ${formData?.branch?.name || 'sin nombre'}`;
        if (type === "setEmployeePassword") return formData?.name || "Empleado";
        if (type === "editContact") return formData?.name || "Tu perfil";
        if (type === "newPayrollPeriod") return "Período de nómina";
        if (type === "editPayrollEntry") return shortEmployeeName(formData?._entry?.employee);
        if (type === "editProveedor") return formData?.nit || formData?.dui || 'Proveedor';
        if (type === "editCliente") return "Datos fiscales";
        if (BRANCH_SUBTITLES.has(type)) return `Sucursal: ${formData?.branch?.name || formData?.name || formData?.branchName || 'nueva'}`;
        if (type === "viewDocument") return "Vista previa del archivo";
        return "Panel de configuración";
    };

    const handleLocalSubmit = async (e) => {
        e.preventDefault();
        setValidationError(null);

        // ==========================================
        // 🚨 LÓGICA: GUARDAR EMPLEADOS
        // ==========================================
        if (type === "newEmployee" || type === "editEmployee") {

            const empError = getEmployeeValidationError(formData, type);
            if (empError) {
                setValidationError(empError);
                return;
            }

            setIsSaving(true);
            try {
                const { addEmployee, updateEmployee } = useStaff.getState();
                const finalData = { ...formData, username: formData.username?.trim().toLowerCase() };
                
                // Se guarda ANTES de borrarlo: es la foto que va al carné del
                // documento de bienvenida, y `finalData` no la lleva a la base.
                const fotoParaElCarne = formData.photoPreview || null;
                delete finalData.photoPreview; 
                delete finalData.effectiveStatus; 
                delete finalData.history; 
                delete finalData.weeklySchedule; 
                delete finalData.birthDate; 
                delete finalData.hireDate;
                delete finalData.branchId;
                delete finalData.roleId;
                delete finalData.secondaryRole;
                delete finalData.created_at; 
                delete finalData.name; 

                if (finalData.branch_id === "") finalData.branch_id = null;
                if (finalData.role_id === "") finalData.role_id = null;
                if (finalData.secondary_role_id === "") finalData.secondary_role_id = null;
                if (finalData.suplente_id === "") finalData.suplente_id = null;
                if (finalData.birth_date === "") finalData.birth_date = null;
                if (finalData.contract_end_date === "") finalData.contract_end_date = null;
                if (finalData.base_salary === "") finalData.base_salary = null;
                if (finalData.weekly_contracted_hours === "") finalData.weekly_contracted_hours = null;

                const { showToast } = useToastStore.getState();
                let idDeLaFicha = formData.id || null;
                if (type === "editEmployee" || (formData.id)) {
                    await updateEmployee(formData.id, finalData);
                    if (showToast) showToast("Personal Actualizado", "Los datos del empleado se guardaron.", "success");
                } else {
                    const created = await addEmployee(finalData);
                    idDeLaFicha = created?.id || null;
                    // La temporal solo existe en esta respuesta — mostrarla al admin
                    // (antes se descartaba y el primer login era imposible sin reset).
                    // El aviso dice cuál de las dos cosas pasó, y lo dice
                    // también cuando además hubo contraseña temporal: «Personal
                    // Registrado» después de enlazar sonaría a que se creó una
                    // segunda ficha, que es justo la duda que enlazar resuelve.
                    const enlazado = created?.enlazadoCon
                        ? `Se unió con los datos de ${created.enlazadoCon}. Su historial se conserva.`
                        : null;
                    /* ── La guarda ya NO es la contraseña temporal ───────────
                     *
                     * Era `if (created?.tempPassword)`, y con eso el documento
                     * entero —casilla marcada incluida— no se armaba al ENLAZAR
                     * con una ficha existente: esa persona conserva la
                     * contraseña que ya tenía, así que no hay ninguna temporal.
                     * Reportado el 2026-08-31 sobre una recontratación: *«¿por
                     * qué no me guardó el documento de bienvenida? Lo guardé
                     * así»*, con la casilla marcada.
                     *
                     * La confusión estaba en el origen: el documento nació para
                     * salvar la contraseña temporal —que sólo existe en esa
                     * respuesta— y quedó atado a ella. Pero además lleva el
                     * carné, la inducción al portal, lo básico del reglamento y
                     * la orientación de ISSS y AFP, y nada de eso depende de si
                     * hay contraseña nueva. Quien vuelve a la empresa lo
                     * necesita igual.
                     *
                     * Hoy son dos preguntas separadas: la contraseña se copia al
                     * portapapeles SI existe, y el documento se arma si lo
                     * pidieron. */
                    const quiereDocumento = formData.descargar_bienvenida !== false;
                    if (created?.tempPassword) {
                        try { await navigator.clipboard.writeText(created.tempPassword); } catch { /* sin permiso de clipboard */ }
                    }
                    if (created?.tempPassword || quiereDocumento) {

                        // ── El documento que se le entrega a la persona ──────────
                        // La contraseña temporal SÓLO existe en esta respuesta: si
                        // nadie la anota en los 20 segundos del aviso, se pierde y
                        // hay que reiniciarla. El documento la guarda, y de paso
                        // dice lo que la persona necesita saber — cómo entrar, qué
                        // le toca con su ISSS y su AFP, y su carné.
                        //
                        // ── El carné que va acá es el DEFINITIVO ─────────────────
                        // Es el `kiosk_pin`: el MISMO código que va a llevar su
                        // carné de plástico. No se emite uno del día. La primera
                        // versión sí lo hacía y estaba mal por dos motivos: ese
                        // vence a medianoche —o sea que el papel deja de servir el
                        // mismo día que se lo entregan— y emitirlo MATA el anterior,
                        // así que un alta que después falla dejaba a alguien sin el
                        // papel que ya tenía.
                        //
                        // Que sea la credencial permanente sube la apuesta y por eso
                        // el documento no la escribe nunca en texto y lo dice: este
                        // papel vale lo mismo que el carné, hasta que llegue el
                        // plástico y también después.
                        // Por `await import()`, como sus dos vecinos de acá abajo:
                        // el documento arma un PDF y un código de barras, y eso no
                        // puede viajar en el chunk de un modal que casi siempre se
                        // abre para otra cosa.
                        /* ── Se descarga sólo si lo pidieron ─────────────────
                         * La casilla del formulario decide. Arranca marcada —la
                         * contraseña temporal sólo existe en esta respuesta— así
                         * que `false` es una decisión explícita de quien crea.
                         *
                         * Cuando NO se descarga, el aviso pasa a mostrar la
                         * contraseña en pantalla: es la única copia que queda, y
                         * callarla sería perderla por haber desmarcado una
                         * casilla. */
                        // El valor del carné lo genera la base al guardar.
                        const valorDelCarne = quiereDocumento && created?.id
                            ? (await fetchCredenciales([created.id])).get(created.id)?.kiosk_pin || null : null;
                        const { descargarDocumentoDeBienvenida } = await import('../plataforma/documentoDeBienvenida');
                        const doc = quiereDocumento ? await descargarDocumentoDeBienvenida({
                            nombre: `${finalData.first_names || ''} ${finalData.last_names || ''}`.trim(),
                            cargo: roles?.find(r => String(r.id) === String(finalData.role_id))?.name || '',
                            sucursalId: finalData.branch_id || null,
                            sala: branches?.find(b => String(b.id) === String(finalData.branch_id))?.name || '',
                            /* El TIPO de la sede, no sólo su nombre: el carné
                               dice «Sala · …» para una farmacia y «Casa Matriz»
                               para administración, y esa diferencia no se puede
                               sacar del nombre sin cruzar por un rótulo. */
                            tipoDeSede: branches?.find(b => String(b.id) === String(finalData.branch_id))?.type || '',
                            /* Y el ID del cargo: dentro de casa matriz, quien es
                               del área administrativa lleva «Administración» y
                               quien no —mantenimiento, servicios generales—
                               lleva «Casa Matriz». Va el id y no el nombre
                               porque hay dos supervisores y sólo uno es del
                               área. */
                            cargoId: finalData.role_id || null,
                            fechaDeInicio: finalData.hire_date || null,
                            usuario: created.username,
                            contrasenaTemporal: created.tempPassword,
                            valorDelCarne,
                            /* La hoja del carné va sólo si se marcó «Todavía no
                               tiene carné»: es exactamente esa pregunta —¿hay
                               que darle uno?— y no una segunda casilla que
                               dijera lo mismo con otras palabras. */
                            conCarne: !!finalData.carne_pendiente,
                            // La foto para el carné. Sale del `photoPreview` del
                            // formulario —que ya es un data URL— y no de la que
                            // se acaba de subir: la subida es asíncrona y su URL
                            // firmada puede no existir todavía cuando se arma el
                            // PDF. Si no hay, el carné sale con las iniciales.
                            foto: fotoParaElCarne,
                            isss_estado: finalData.isss_estado || null,
                            afp_estado: finalData.afp_estado || null,
                        }) : { ok: false, omitido: true };
                        // Un documento con credenciales es una salida de datos del
                        // portal, y las salidas se anotan (`export_log`).
                        if (doc.ok) {
                            const { registrarEgreso } = await import('@nucleo/data/egreso');
                            registrarEgreso('staff_list', { formato: 'pdf', filas: 1, detalle: { motivo: 'documento de accesos al crear personal' } });
                        }

                        if (showToast) showToast(
                            doc.omitido
                                ? (enlazado ? "Datos enlazados" : "Empleado creado")
                                : (enlazado ? "Datos enlazados · Documento de bienvenida" : "Empleado creado · Documento de bienvenida"),
                            doc.ok
                                ? `${enlazado ? enlazado + ' ' : ''}Se descargó el documento con sus accesos${finalData.carne_pendiente ? ' y su carné para recortar' : ''}. Entrégaselo o imprímelo.`
                                /* Sin contraseña temporal no se la nombra: al enlazar
                                   la persona conserva la suya, y escribir «Contraseña:
                                   undefined» convertiría un caso normal en una alarma. */
                                : `${enlazado ? enlazado + ' ' : ''}Usuario: ${created.username}`
                                  + (created.tempPassword
                                      ? ` · Contraseña: ${created.tempPassword} (copiada al portapapeles). `
                                        + (doc.omitido
                                            ? 'Anota la contraseña antes de cerrar. Después ya no se puede ver.'
                                            : 'No se pudo generar el documento. Anota la contraseña antes de cerrar.')
                                      : (created.accesoFallo
                                          ? ' · todavía no tiene acceso al portal (mira el aviso).'
                                          : ' · entra con la contraseña que ya tenía.')
                                        + (doc.omitido ? '' : ' No se pudo generar el documento.')),
                            doc.ok ? "success" : "warning",
                            20000
                        );
                    } else if (showToast) {
                        // Al enlazar con alguien que ya eligió su contraseña no
                        // hay temporal que entregar, y esa ausencia se lee como
                        // que algo falló. Se dice: la conserva, a propósito.
                        const conserva = created?.contrasenaConservada
                            ? `Entra igual que siempre, con el usuario ${created.username} y la contraseña que ya tenía.`
                            : null;
                        showToast(
                            enlazado ? "Datos enlazados" : "Empleado registrado",
                            [enlazado, conserva].filter(Boolean).join(' ') || "Los datos del empleado se guardaron.",
                            "success",
                            enlazado ? 12000 : undefined
                        );
                    }

                    // Lo que quedó pendiente DESPUÉS de crear la ficha: el
                    // acceso, la foto, los documentos, las sucursales o los
                    // datos protegidos. La ficha está guardada; esto dice qué
                    // completar, en vez de un «guardado» que no era del todo
                    // cierto (2026-10-14).
                    if (created?.avisos?.length && showToast) {
                        showToast(
                            "Los datos se guardaron, pero falta algo",
                            created.avisos.join(' '),
                            "warning",
                            30000
                        );
                    }

                    // El usuario ES la credencial. Si no se pudo mover, la ficha
                    // quedó guardada y la persona sigue entrando con el de
                    // antes: hay que decir cuál, no dejarlo en la consola.
                    if (created?.avisoDeUsuario && showToast) {
                        showToast(
                            "El usuario quedó como estaba",
                            `Los datos se guardaron, pero esa persona sigue entrando como ${created.username}: ${created.avisoDeUsuario}`,
                            "warning",
                            15000
                        );
                    }

                    /* ── Acá se imprimía un carné de papel, y estaba mal ─────
                     *
                     * «Todavía no tiene carné» disparaba `entregarCarneDePapel`:
                     * al guardar el alta se abría el diálogo de impresión de la
                     * ticketera. El usuario lo corrigió el 2026-08-31: *«eso es
                     * incorrecto, el carné lo tiene el PDF; ese selector era
                     * para ponerlo o no el carné en el PDF»*.
                     *
                     * Hoy la casilla decide la HOJA DEL CARNÉ del documento de
                     * bienvenida (`conCarne`, más arriba) y no imprime nada. El
                     * carné de papel sigue existiendo —vale hasta medianoche y
                     * se usa cuando alguien llega sin el suyo— pero se pide
                     * desde el perfil, a mano, que es donde se sabe que hace
                     * falta. Ver `BotonCarneDePapel`. */
                }

                // El borrador del alta se limpia por el canónico: escrito a
                // mano quedaría apuntando a una clave que ya nadie escribe, y
                // el borrador sobreviviría al alta ofreciéndose de nuevo.
                // ── La pasantía, con la ficha ya guardada (2026-11-03) ──────
                // Va después a propósito: necesita el id de la ficha. Si falla,
                // la ficha y su acceso YA existen — se dice qué faltó en vez de
                // un «no se pudo guardar» que mandaría a crearla dos veces.
                if (formData.tipo_ficha === TIPO_FICHA_PRACTICANTE && idDeLaFicha) {
                    try {
                        await useStaff.getState().guardarPasantiaDeFicha(idDeLaFicha, formData);
                    } catch (errPasantia) {
                        console.error('guardarPasantiaDeFicha:', errPasantia);
                        if (showToast) showToast(
                            'Los datos se guardaron, pero la práctica no del todo',
                            `${mensajeAmigable(errPasantia)} Ábrela desde Practicantes y vuelve a guardar.`,
                            'warning', 20000);
                    }
                }

                clearDraft('alta_empleado');
                onClose();
            } catch (err) {
                console.error("Error guardando empleado:", err);
                if (err?.message?.startsWith('HEADCOUNT_LIMIT:')) {
                    const { showToast } = useToastStore.getState();
                    showToast('Límite de Organigrama', mensajeConPrefijo(err, 'HEADCOUNT_LIMIT:'), 'error');
                } else {
                    // `err.message` pelado acá mostraba el error de Postgres dentro
                    // del formulario, donde el guardia del toast no llega.
                    setValidationError(mensajeAmigable(err, "No se pudo guardar. Revisa que no falten datos."));
                }
            } finally {
                setIsSaving(false);
            }
            return;
        }

        // ==========================================
        // LÓGICA: DOCUMENTO DEL EXPEDIENTE
        // ==========================================
        if (type === "addCustomDocument" || type === "editCustomDocument") {
            const docData = formData.newDocData;

            const problemaDelDoc = docData ? problemaDelDocumentoPropio(docData, { seLeeDelArchivo: !!docData.file }) : 'El nombre del documento es obligatorio.';
            if (problemaDelDoc) {
                setValidationError(problemaDelDoc);
                return;
            }

            setIsSaving(true);
            try {
                const docId = formData.docId || crypto.randomUUID();
                let fileUrl = docData.url || null;
                let aiSummary = docData.aiSummary || null;

                const originalBranch = formData.branch?.id ? formData.branch : formData;
                const targetBranchId = originalBranch.id;

                if (docData.file) {
                    try {
                        const NOMBRE_DEL_BUCKET = 'documents';
                        const fileExt = docData.file.name.split('.').pop();
                        const filePath = rutaDelDocumentoPropio(targetBranchId, docId, fileExt);

                        const publicUrl = await subirArchivo(NOMBRE_DEL_BUCKET, filePath, docData.file, { upsert: true });

                        fileUrl = publicUrl;

                        try {
                            const { data: aiResponse, error: aiError } = await analizarDocumento({ filePath: filePath, bucketName: NOMBRE_DEL_BUCKET });

                            if (!aiError && aiResponse?.success && aiResponse.aiData) {
                                aiSummary = aiResponse.aiData.aiSummary;
                                // La misma regla que los documentos fijos: si quien
                                // guarda no tocó la fecha, manda el papel — también al
                                // reemplazar por la renovación, que trae la fecha vieja.
                                const anterior = (originalBranch.settings?.customDocs || []).find(d => d.id === docId) || {};
                                const emision = fechaLeidaQueSeAplica({ leida: aiResponse.aiData.issueDate, puesta: docData.issueDate, anterior: anterior.issueDate });
                                if (emision) docData.issueDate = emision;
                                const vence = fechaLeidaQueSeAplica({ leida: aiResponse.aiData.expDate, puesta: docData.expDate, anterior: anterior.expDate });
                                if (vence) docData.expDate = vence;
                            }
                        } catch (aiCatchedError) {
                            console.error("Error AI:", aiCatchedError);
                        }

                    } catch (uploadFail) {
                        setValidationError(`Error al subir: ${uploadFail.message}.`);
                        setIsSaving(false);
                        return;
                    }

                    // La fecha se dejó vacía para que la leyera el papel y el papel
                    // no la trajo: se pide, no se guarda un documento sin ella.
                    if (problemaDelDocumentoPropio(docData)) {
                        setValidationError(`${problemaDelDocumentoPropio(docData)} No se pudo leer del documento: escríbela y vuelve a guardar.`);
                        setIsSaving(false);
                        return;
                    }
                }

                // La forma del documento y dónde va: núcleo (`expedienteDeSucursal`),
                // la misma que usa la app.
                const documentObject = documentoPropio({ id: docId, datos: docData, url: fileUrl, aiSummary });
                const updatedSettings = ajustesConDocumentoPropio(originalBranch.settings, documentObject);
                const payloadToSave = { ...originalBranch, settings: updatedSettings };

                const { updateBranch, appendAuditLog } = useStaff.getState();
                await updateBranch(targetBranchId, payloadToSave);

                if (appendAuditLog) {
                    await appendAuditLog('DOC_AGREGADO', targetBranchId, {
                        timeline_title: type === "addCustomDocument" ? `Nuevo Documento: ${documentObject.title}` : `Documento Actualizado: ${documentObject.title}`,
                        dimension: 'LEGAL',
                        // La bitácora la lee una persona: va el rótulo, no la
                        // clave con la que se guarda.
                        new_value: CATEGORIAS_DOCUMENTO[documentObject.category].label
                    });
                }

                window.dispatchEvent(new CustomEvent('force-history-refresh'));
                onClose();
            } catch (err) {
                console.error("Error guardando db:", err);
                setValidationError(mensajeAmigable(err, "No se pudo guardar el documento. Intenta de nuevo."));
            } finally {
                setIsSaving(false);
            }
            return;
        }

        if (BRANCH_ACTIONS.has(type)) {
            setIsSaving(true);
            try {
                const payloadToSave = { ...formData };

                if (type === "newBranch" || type === "editBranch") {
                    const nameToValidate = payloadToSave.name || payloadToSave.branchName || "";
                    if (!nameToValidate.trim()) {
                        setValidationError("Falta el Nombre Comercial.");
                        setIsSaving(false);
                        return;
                    }
                    payloadToSave.name = nameToValidate;
                }

                if (type === "editBranchHorarios") {
                    // Núcleo (`horarioIncompleto`): la misma regla que la app.
                    if (horarioIncompleto(payloadToSave.weeklyHours || payloadToSave.weekly_hours)) {
                        setValidationError("Existen días marcados como 'Abiertos' que no tienen hora asignada.");
                        setIsSaving(false);
                        return;
                    }
                    // `horario_de_sala()` y el estado «abierta ahora» no saben
                    // de un cierre después de la medianoche (los días
                    // especiales ya lo prohíben con un CHECK).
                    if (horarioCruzaMedianoche(payloadToSave.weeklyHours || payloadToSave.weekly_hours)) {
                        setValidationError("La hora de cierre tiene que ser posterior a la de apertura en todos los días abiertos.");
                        setIsSaving(false);
                        return;
                    }
                }

                if (type === 'newBranch') {
                    if (addBranch) await addBranch(payloadToSave);
                    else if (handleSubmit) { setFormData(payloadToSave); await handleSubmit(e); }
                } else {
                    const branchIdToUpdate = payloadToSave.id || payloadToSave.branchId;
                    await updateBranch(branchIdToUpdate, payloadToSave);
                    window.dispatchEvent(new CustomEvent('force-history-refresh'));
                }

                // La ficha quedó guardada, así que el borrador ya no sirve.
                // DESPUÉS del `await` y dentro del `try`, igual que en el
                // guardado de una novedad: si el guardado falla, lo escrito
                // tiene que seguir ahí — que es justamente para lo que existe.
                descartarBorrador();
                onClose();
            } catch (err) {
                console.error("Error al guardar la sucursal:", err);
                const errorMsg = mensajeSiHay(err) || err?.error_description || (typeof err === 'string' ? err : "Error interno al guardar los datos en el servidor.");
                setValidationError(errorMsg);
            } finally {
                setIsSaving(false);
            }
            return;
        }

        if (type === "editBranchLeadership") {
            // La asignación vive en el store (`asignarJefaturaDeSucursal`), la
            // misma que usa la app: el cargo se resuelve contra la tabla y, si
            // no resuelve, no se escribe nada.
            setIsSaving(true);
            try {
                await useStaff.getState().asignarJefaturaDeSucursal(formData);
                window.dispatchEvent(new CustomEvent('force-history-refresh'));
                onClose();
            } catch (err) {
                console.error("Error guardando jefatura:", err);
                setValidationError(mensajeAmigable(err, "Error al procesar el relevo de personal."));
            } finally {
                setIsSaving(false);
            }
            return;
        }

        if (type === "registerPayment") {
            const { _currentService, _paymentData, _auditPayload, id, settings } = formData;

            const problemaDelPagoActual = problemaDelPago(_paymentData);
            if (problemaDelPagoActual) {
                setValidationError(problemaDelPagoActual);
                return;
            }

            setIsSaving(true);
            try {
                const { registerBranchExpense } = useStaff.getState();
                // El registro (con el vencimiento del día de pago) sale del
                // núcleo, el mismo que arma la app. El comprobante lo sube y lo
                // versiona `registerBranchExpense`, que también deja la bitácora.
                const expenseRecord = registroDelPago(settings, _currentService, _paymentData);

                if (registerBranchExpense) await registerBranchExpense(id, expenseRecord);

                const { showToast } = useToastStore.getState();
                if (showToast) showToast("Pago Registrado", `El pago de ${_paymentData.billing_month} se guardó con éxito.`, "success");

                window.dispatchEvent(new CustomEvent('force-history-refresh'));
                onClose();
            } catch (err) {
                // El mensaje del store dice QUÉ pasó (p. ej. «el pago quedó
                // registrado, pero…»): reintentar a ciegas lo duplicaba.
                setValidationError(mensajeAmigable(err, "No se pudo procesar el pago."));
            } finally {
                setIsSaving(false);
            }
            return;
        }

        if (type === "rehireEmployee") {
            const falta = faltaParaRecontratar(formData, formData);
            if (falta) {
                setValidationError(falta);
                return;
            }
            setIsSaving(true);
            try {
                const { rehireEmployee } = useStaff.getState();
                const esContratoNuevo = !!contratoVencido(formData);
                await rehireEmployee(formData.id, datosDeRecontratacion(formData));
                const { showToast } = useToastStore.getState();
                if (showToast) showToast(esContratoNuevo ? "Contrato nuevo registrado" : "Recontratación registrada",
                    esContratoNuevo ? `Se cerró el contrato anterior y empezó el nuevo de ${shortEmployeeName(formData)}.` : `${shortEmployeeName(formData)} ha sido recontratado/a.`, "success");
                descartarBorrador();   // la recontratación existe: el borrador ya no sirve
                onClose();
            } catch (err) {
                setValidationError(mensajeAmigable(err, "Error al procesar la recontratación."));
            } finally {
                setIsSaving(false);
            }
            return;
        }

        if (type === "vacationRecall") {
            const falta = faltaParaIngreso(formData, vacacionEnCurso(formData.employee, hoySV()));
            if (falta) {
                setValidationError(falta);
                return;
            }
            setIsSaving(true);
            try {
                const { vacationRecallEmployee } = useStaff.getState();
                const result = await vacationRecallEmployee(formData.employee.id, formData);
                const { showToast } = useToastStore.getState();
                showToast(
                    "Ingreso Autorizado",
                    `${shortEmployeeName(formData.employee)} · ${textoDeIngresoAutorizado(result)}`,
                    "success"
                );
                onClose();
            } catch (err) {
                setValidationError(mensajeAmigable(err, "Error al registrar el ingreso."));
            } finally {
                setIsSaving(false);
            }
            return;
        }

        if (handleSubmit) {
            setIsSaving(true);
            try {
                await handleSubmit(e);
                // El evento quedó registrado. Se descarta DESPUÉS del `await` y
                // no antes: si el guardado falla, lo escrito tiene que seguir ahí.
                descartarBorrador();
                window.dispatchEvent(new CustomEvent('force-history-refresh'));
            } catch (err) {
                // Los dos prefijos de protocolo traen copy escrita a mano; todo
                // lo demás pasa por el traductor. Con `err.message` pelado, crear
                // una quincena sin permiso mostraba el rechazo del RLS en inglés
                // (prueba en vivo, 2026-10-22).
                const msg = /^(OVERLAP_ERROR|HEADCOUNT_LIMIT):/.test(err?.message || '')
                    ? mensajeConPrefijo(err, err.message.split(':')[0], 'Ocurrió un error inesperado.')
                    : mensajeAmigable(err, 'Ocurrió un error inesperado.');
                setValidationError(msg);
            } finally {
                setIsSaving(false);
            }
        }
    };

    // El gate mira el montaje-para-SALIDA y no `isOpen` a secas: cortar en el
    // mismo tick del cierre desmontaba el componente antes de que
    // `ModalShell` pudiera animar nada. Ver `useMontadoParaSalida`.
    if (!montadoParaSalida) return null;

    const FallbackLoader = () => <LoadingState variant="content" label="Cargando" />;

    // Tipos que necesitan que su contenido llene el modal (visor de PDF/documento con
    // scroll interno propio) en vez de altura natural por contenido. `min-h-full`/`h-full`
    // (porcentaje) no resuelve de forma confiable como "definite" a través de este árbol
    // (scrollRef es overflow-y-auto) — confirmado con Playwright: el contenido colapsaba a
    // ~430px de los ~850px disponibles. Encadenar flex-1/min-h-0 en cada nivel es robusto.
    const fillHeight = type === 'viewDocument' || type === 'viewPurchaseDte' || type === 'viewSalesDte';
    // Sin `max-h` propio: el tope lo pone `LiquidModal` (2026-08-15). `h-[85vh]`
    // se queda porque no es un tope sino lo contrario —los visores de documento
    // tienen que OCUPAR el alto, si no el PDF colapsa—, y convive con el tope
    // del canónico sin pelearse: 85vh es menor que su 88dvh.
    const getModalHeightClass = () => fillHeight ? 'h-[85vh]' : 'h-fit';
    const hidesHeader = HIDES_HEADER.has(type);
    const esFichaDeEmpleado = type === 'newEmployee' || type === 'editEmployee';
    const hidesFooter = HIDES_FOOTER.has(type);
    // La foto que se acaba de elegir en el alta/edición de un empleado, para
    // el avatar del encabezado (la guardada la resuelve `AvatarConEstado`).
    const fotoRecienElegida = formData?.photoPreview || null;
    const iconoDelModal = iconoDelTipo(type);
    // La ficha que ya existe lleva SIEMPRE su avatar (foto, o la inicial si no
    // tiene); el alta, sólo cuando ya eligió foto (2026-10-26). La marca de
    // pendientes se apaga: el banner de abajo ya la dice.
    const avatarDelModal = esFichaDeEmpleado && (type === 'editEmployee' || fotoRecienElegida) ? (
        <AvatarConEstado emp={{ id: formData.id, name: formData.name, status: formData.status,
                hire_date: formData.hire_date, photo: fotoRecienElegida || null, photo_url: null }}
            px={48} pendientes={false} />
    ) : undefined;

    return (
        <LiquidModal open={isOpen} onClose={onClose} maxWidth={getModalSize()} zClass="z-modal" className={getModalHeightClass()} ariaLabel={getModalTitle()}
            soloConBoton={esFichaDeEmpleado}>

                {!hidesHeader && (
                    /* El encabezado es el del canónico (2026-10-29). El ícono de
                       cada tipo sale de `ICONO_DEL_MODAL`; la ficha de empleado
                       lleva la cara de la persona y va `compacto` (en el teléfono
                       el encabezado se comía ~70% del alto). */
                    <LiquidModal.Header
                        titulo={getModalTitle()}
                        subtitulo={getModalSubtitle() || undefined}
                        icono={iconoDelModal.icono}
                        tono={iconoDelModal.tono}
                        avatar={avatarDelModal}
                        compacto={esFichaDeEmpleado}
                        onClose={onClose}
                    >
                        {(type === 'newEmployee' || type === 'editEmployee') && (
                            <div className="flex items-center justify-center">
                                {EMP_STEPS.map((step, idx) => {
                                    const isComplete = empStepCompletion[step.key];
                                    const isActive = empActiveTab === step.key;
                                    const StepIcon = step.icon;
                                    return (
                                        <React.Fragment key={step.key}>
                                            {idx > 0 && (
                                                <div className={`h-[2px] w-5 sm:w-10 md:w-16 mx-1 rounded-full transition-all duration-[var(--dur-lento)] ${empStepCompletion[EMP_STEPS[idx - 1].key] ? 'bg-success' : 'bg-divider'}`} />
                                            )}
                                            <button
                                                type="button"
                                                data-foco="hijo"
                                                onClick={() => setEmpActiveTab(step.key)}
                                                // El acuse: son los pasos del expediente de
                                                // empleado y en el teléfono se tocan para
                                                // saltar de sección. El círculo ya reacciona
                                                // al puntero (`group-hover:`), que ahí no
                                                // existe. `min-h` de paso: el rótulo es micro.
                                                /* ── El aro de foco va en el CÍRCULO, no en el botón ──
                                                   El botón es una columna —círculo arriba, rótulo
                                                   abajo—, así que el anillo global (`button:focus-visible`,
                                                   `outline` rectangular) dibujaba un CUADRADO alrededor
                                                   de los dos. Sobre un icono redondo eso se lee como un
                                                   defecto de dibujo, no como «este control tiene el
                                                   foco»: lo reportó el usuario con una captura —«no se ve
                                                   bien ese recuadro, rompe que es redondo el icono»—.

                                                   Es el mismo problema que ya se había resuelto en el
                                                   sidebar por el otro lado: ahí el anillo se salía del
                                                   panel y se recortaba. La lección repetida es que el
                                                   anillo tiene que seguir la FORMA del control, y cuando
                                                   el control no es la caja del botón hay que decírselo.

                                                   No se quita el indicador: se muda al círculo, que es
                                                   redondo, así que el aro también. */
                                                className="flex flex-col items-center gap-1.5 group min-h-[var(--tap-min)] transition-transform duration-[var(--dur-fast)] active:scale-[0.97]"
                                            >
                                                <div className={`w-8 h-8 md:w-9 md:h-9 rounded-full flex items-center justify-center transition-all duration-[var(--dur-slow)] border-2 shadow-sm group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-[var(--focus-ring-color)] ${isComplete ? 'bg-success-solid border-transparent text-white' : isActive ? 'bg-brand border-transparent text-white scale-110 shadow-[var(--shadow-glow-brand)]' : 'bg-surface-card border-border-card text-content-3 group-hover:border-brand/40 group-hover:text-brand-text'}`}>
                                                    {isComplete ? <CheckCircle2 size={18} strokeWidth={2.5} /> : <StepIcon size={15} strokeWidth={2} />}
                                                </div>
                                                <span className={`text-micro font-black uppercase tracking-widest transition-colors whitespace-nowrap ${isActive ? 'text-brand-text' : isComplete ? 'text-success' : 'text-content-2'}`}>
                                                    {step.label}
                                                </span>
                                            </button>
                                        </React.Fragment>
                                    );
                                })}
                            </div>
                        )}
                    </LiquidModal.Header>
                )}

                <LiquidModal.Body ref={scrollRef} relleno={false}
                    className={`scrollbar-hide w-full ${fillHeight ? 'flex flex-col' : ''}`}>
                    <div className={`flex flex-col w-full ${fillHeight ? 'flex-1 min-h-0' : 'min-h-full'} ${hidesHeader ? 'p-0' : 'px-6 md:px-10 py-6'}`}>
                        {validationError && (
                            <Notice variant="danger" icon={AlertCircle} bloque className="mb-6 shrink-0">{validationError}</Notice>
                        )}

                        {hayQueOfrecer && (
                            <AvisoDeBorrador
                                className="mb-4"
                                cuando={borradorCuando}
                                onRecuperar={recuperarBorrador}
                                onDescartar={descartarOfrecimiento}
                            />
                        )}

                        <form id="unified-modal-form" onSubmit={handleLocalSubmit} className={`flex-1 flex flex-col relative w-full pb-4 ${fillHeight ? 'min-h-0' : ''}`}>
                            <Suspense fallback={<FallbackLoader />}>
                                {type === "viewAuditDetail" && <FormAuditDetail data={formData} />}
                                {type === "manageKiosks" && <FormDispositivos formData={formData} />}
                                
                                {type === "newEmployee" && <FormEmpleadoNuevo formData={formData || {}} setFormData={setFormData} branches={branches} roles={roles} activeTab={empActiveTab} setActiveTab={setEmpActiveTab} onValidationChange={(ok, motivo, campo, ir) => { setIsFormValid(ok); setMotivoNoGuardable(motivo ?? null); setCampoNoGuardable(campo ?? null); setIrAlCampoDelForm(() => ir || null); }} />}
                                {type === "editEmployee" && <FormEmpleadoNuevo formData={formData || {}} setFormData={setFormData} branches={branches} roles={roles} isEditMode={true} activeTab={empActiveTab} setActiveTab={setEmpActiveTab} onValidationChange={(ok, motivo, campo, ir) => { setIsFormValid(ok); setMotivoNoGuardable(motivo ?? null); setCampoNoGuardable(campo ?? null); setIrAlCampoDelForm(() => ir || null); }} />}
                                
                                {(type === "newBranch" || type === "editBranch") && <FormSucursal formData={formData} setFormData={setFormData} section="general" />}
                                {type === "editBranchHorarios" && <FormSucursal formData={formData} setFormData={setFormData} section="horarios" />}
                                {type === "editBranchLegal" && <FormSucursal formData={formData} setFormData={setFormData} section="legal" />}
                                {type === "editBranchInmueble" && <FormSucursal formData={formData} setFormData={setFormData} section="inmueble" />}
                                {type === "editBranchServicios" && <FormSucursal formData={formData} setFormData={setFormData} section="servicios" />}

                                {type === "newEvent" && <FormNovedad formData={formData} setFormData={setFormData} branches={branches} activeEmployee={activeEmployee} onValidationChange={(ok, motivo, campo) => { setIsFormValid(ok); setMotivoNoGuardable(motivo ?? null); setCampoNoGuardable(campo ?? null); }} />}
                                
                                {type === "uploadDocument" && <FormUploadOnly formData={formData} setFormData={setFormData} />}
                                {type === "viewRoleEmployees" && <FormRoleEmployees formData={formData} />}
                                {type === "viewAnnouncementReaders" && <FormAnnouncements data={formData} onClose={onClose} />}
                                {type === "editSrsPermit" && <FormSrsPermit formData={formData} setFormData={setFormData} />}
                                {type === "editPharmacyRegent" && <FormPharmacyRegent formData={formData} setFormData={setFormData} onClose={onClose} />}
                                {type === "editPharmacovigilance" && <FormPharmacovigilance formData={formData} setFormData={setFormData} onClose={onClose} />}
                                {type === "editNursingRegents" && <FormNursingRegents formData={formData} setFormData={setFormData} />}

                                {type === "viewBranchEmployees" && <FormBranchEmployees formData={formData} setView={setView} setActiveEmployee={setGlobalActiveEmployee} onClose={onClose} />}
                                {type === "viewWfmAnalytics" && <FormWfmAnalytics branches={branches} />}
                                {type === "viewDocument" && <FormDocumentViewer formData={formData} onClose={onClose} />}
                                {type === "viewPurchaseDte" && <FormPurchaseDteViewer formData={formData} onClose={onClose} />}
                                {type === "viewSalesDte" && <FormSalesDteViewer formData={formData} onClose={onClose} />}
                                {type === "manageService" && <FormServicePayment formData={formData} setFormData={setFormData} />}
                                {type === "registerPayment" && <FormRegisterPayment formData={formData} setFormData={setFormData} />}
                                {type === "editBranchLeadership" && <FormLeadership formData={formData} setFormData={setFormData} />}
                                {(type === "addCustomDocument" || type === "editCustomDocument") && <FormAddCustomDocument formData={formData} setFormData={setFormData} type={type} />}

                                {type === "setEmployeePassword" && <FormSetPassword formData={formData} onClose={onClose} />}
                                {type === "editContact" && <FormEditContact formData={formData} onClose={onClose} />}
                                {type === "rehireEmployee" && <FormRehireEmployee formData={formData} setFormData={setFormData} branches={branches} roles={roles} />}
                                {type === "vacationRecall" && <FormVacationRecall formData={formData} setFormData={setFormData} />}
                                {type === "newPayrollPeriod" && <FormNewPayrollPeriod formData={formData} setFormData={setFormData} />}
                                {type === "editPayrollEntry" && <FormEditPayrollEntry formData={formData} setFormData={setFormData} />}
                                {type === "editProveedor" && <FormProveedorDetail formData={formData} onClose={onClose} />}
                                {type === "editCliente" && <FormClienteDetail formData={formData} />}
                            </Suspense>
                        </form>
                    </div>
                </LiquidModal.Body>

                {!hidesFooter && (() => {
                    const isEmpForm = type === 'newEmployee' || type === 'editEmployee';
                    const EMP_STEP_KEYS = ['personal', 'laboral', 'nomina', 'documentos'];
                    // Los rótulos salen de EMP_STEPS: el practicante dice «Práctica» y
                    // «Acceso», y el botón de volver decía «Nómina» (2026-11-03).
                    const EMP_STEP_LABELS = Object.fromEntries(EMP_STEPS.map(st => [st.key, st.label]));
                    const empIdx = EMP_STEP_KEYS.indexOf(empActiveTab);
                    const prevStep = isEmpForm && empIdx > 0 ? EMP_STEP_KEYS[empIdx - 1] : null;
                    const nextStep = isEmpForm && empIdx < EMP_STEP_KEYS.length - 1 ? EMP_STEP_KEYS[empIdx + 1] : null;
                    // Al editar, faltan campos obligatorios en CUALQUIER pestaña deben
                    // deshabilitar Guardar — no solo los de la pestaña visible — para que
                    // el botón refleje de verdad si se puede guardar o no.
                    const empError = isEmpForm ? getEmployeeValidationError(formData, type) : null;
                    const empSaveDisabled = isSaving || !isFormValid || !!empError;
                    const empSaveTitle = empError
                        || motivoNoGuardable
                        || (!isFormValid ? 'Completa los campos marcados como "Requerido" en cualquier pestaña antes de guardar.' : undefined);
                    // A dónde lleva el aviso: el campo del error que se está mostrando.
                    const empCampo = empError ? campoDelErrorDeEmpleado(formData, type) : (motivoNoGuardable ? campoNoGuardable : null);
                    const irAlEmpCampo = empCampo && irAlCampoDelForm ? () => irAlCampoDelForm(empCampo) : null;
                    if (isEmpForm) {
                        return (
                            <LiquidModal.Footer>
                                {/* LEFT: Anterior */}
                                {prevStep ? (
                                    <Button variant="secondary" icon={ChevronLeft} disabled={isSaving} onClick={() => setEmpActiveTab(prevStep)}>{EMP_STEP_LABELS[prevStep]}</Button>
                                ) : <div />}

                                {/* CENTER: Cancelar, y POR QUÉ no se puede guardar.
                                    El `title` del botón no alcanza: con el dedo no hay
                                    cursor que pasar por encima, y en un formulario de
                                    cuatro pestañas el campo que falta puede estar en
                                    otra. Se dice acá, al lado del botón apagado. */}
                                <div className="flex items-center gap-3 min-w-0">
                                    {/* En el teléfono no: la ✕ y el gesto de bajar la hoja ya
                                        cierran, y como tercer botón ocupaba una fila entera. */}
                                    <span className="hidden sm:inline-flex">
                                        <Button variant="secondary" disabled={isSaving} onClick={onClose}>Cancelar</Button>
                                    </span>
                                    {empSaveDisabled && !isSaving && empSaveTitle && (
                                        <AvisoDeFalta motivo={empSaveTitle} onIr={irAlEmpCampo} className="max-w-[26rem]" />
                                    )}
                                </div>

                                {/* RIGHT: Siguiente y Guardar.
                                    ── Guardar SIEMPRE está en pantalla ────────────────────
                                    Hasta el 2026-08-28, en un ALTA sólo aparecía en la última
                                    pestaña: para guardar había que atravesar Personal,
                                    Contrato y Nómina aunque no hubiera nada que poner ahí. Eso
                                    tenía sentido cuando el alta exigía media ficha; desde que
                                    «vacío se guarda, mal escrito no» (ver `isFormFullyValid`),
                                    esconderlo sólo obliga a caminar hasta el final para
                                    ejercer algo que ya se podía hacer desde el principio.

                                    Sigue pudiendo estar DESHABILITADO —lo decide
                                    `empSaveDisabled`— y ahí el `title` dice qué falta. Un
                                    botón apagado que explica es información; uno ausente no
                                    dice nada, y quien lo busca concluye que no se puede
                                    guardar nunca. */}
                                <div className="flex items-center gap-2">
                                    {nextStep && (
                                        <Button variant="secondary" disabled={isSaving} onClick={() => setEmpActiveTab(nextStep)}>{EMP_STEP_LABELS[nextStep]}
                                            <ChevronRight size={15} strokeWidth={2.5} /></Button>
                                    )}
                                    <Button type="submit" form="unified-modal-form" size="lg"
                                        disabled={empSaveDisabled} loading={isSaving} icon={Save} title={empSaveTitle}>
                                        {isSaving ? 'Guardando' : 'Guardar'}
                                    </Button>
                                </div>
                            </LiquidModal.Footer>
                        );
                    }

                    return (
                        <LiquidModal.Footer>
                            <Button variant="secondary" size="lg" disabled={isSaving} onClick={onClose}>Cancelar</Button>
                            {/* POR QUÉ no se puede guardar. En una novedad el motivo
                                puede ser legal —la hoja de renuncia vencida, la causal
                                que falta— y sin esto el botón sólo aparecía apagado
                                (2026-11-11). Igual que en la ficha del empleado. */}
                            {!isFormValid && !isSaving && (
                                <AvisoDeFalta motivo={motivoNoGuardable}
                                    onIr={campoNoGuardable ? () => irAlCampo(campoNoGuardable, document.getElementById('unified-modal-form') || document) : null} />
                            )}
                            <Button type="submit" form="unified-modal-form" size="lg" title={motivoNoGuardable || undefined}
                        disabled={isSaving || !isFormValid} loading={isSaving} icon={Save}>
                        {isSaving ? 'Guardando' : 'Guardar'}
                    </Button>
                        </LiquidModal.Footer>
                    );
                })()}
        </LiquidModal>
    );
};

export default UnifiedModal;