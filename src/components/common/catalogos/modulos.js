// Los módulos del menú — la mitad de la INTERFAZ.
//
// El catálogo vive en el núcleo (`constants/moduleMap.js`) con cada ícono por NOMBRE
// (`icono: 'Home'`), porque una app nativa no puede reutilizar un catálogo que
// trae adentro componentes de la web. Esto le pone los componentes de
// `lucide-react` y entrega la MISMA API de siempre —las pantallas sólo cambian
// de dónde la importan—. Importa exactamente los íconos que importaba el
// catálogo, así ninguna pantalla carga más que antes. Enfrentado entrada por
// entrada contra la versión anterior: mismo componente. Plan en
// `docs/PLAN-NUCLEO-PORTABLE-2026-09-24.md`.
import {
    Camera,
    CalendarCheck,
    HandCoins,
    Monitor,
    Calendar,
    Building2,
    ShieldCheck,
    LogOut,
    Menu,
    User,
    Megaphone,
    AlertTriangle,
    Activity,
    ChevronLeft,
    ChevronRight,
    ChevronDown,
    X,
    ClipboardList,
    Palmtree,
    Lock,
    Home,
    Bell,
    FolderOpen,
    Cake,
    TrendingUp,
    Gift,
    Users,
    Package,
    DollarSign,
    FileText,
    BarChart2,
    PenLine,
    Receipt,
    Target,
    FlaskConical,
    MessageCircle,
    Smartphone,
    PackageMinus,
    ShoppingCart,
    ShoppingBag,
    ClipboardCheck,
    Mic,
    RadioTower,
    Ghost,
    Mail,
    Truck,
    Boxes,
    Search,
    Wrench,
    BookOpen,
    Contact,
    Gem,
    MessageSquareWarning,
    Calculator,
    ArrowLeftRight,
    ReceiptText,
    MonitorSmartphone,
    Printer,
    IdCard,
    Wallet,
    Landmark,
    History,
    PackagePlus,
    Thermometer,
    Star,
    Syringe,
    CreditCard,
    Route,
} from 'lucide-react';
import { MODULE_MAP as BASE } from '@nucleo/constants/moduleMap';
import { MENU_GROUPS as GRUPOS } from '@nucleo/constants/menuGroups';

export * from '@nucleo/constants/moduleMap';

const ICONOS = {
    Camera,
    Activity,
    AlertTriangle,
    ArrowLeftRight,
    BarChart2,
    Bell,
    BookOpen,
    Boxes,
    Building2,
    Cake,
    Calculator,
    Calendar,
    CalendarCheck,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ClipboardCheck,
    Mic,
    ClipboardList,
    Contact,
    Gem,
    MessageSquareWarning,
    DollarSign,
    FileText,
    FlaskConical,
    FolderOpen,
    Ghost,
    Gift,
    HandCoins,
    Home,
    IdCard,
    Landmark,
    Lock,
    LogOut,
    Mail,
    Megaphone,
    Menu,
    Monitor,
    MonitorSmartphone,
    Package,
    PackageMinus,
    History,
    PackagePlus,
    Palmtree,
    PenLine,
    Printer,
    RadioTower,
    Receipt,
    ReceiptText,
    Search,
    ShieldCheck,
    ShoppingCart,
    // Reservas (2026-10-21). Sin esta entrada el menú pinta `undefined` y
    // AppLayout entero se cae al darle el módulo a alguien.
    ShoppingBag,
    MessageCircle,
    Smartphone,
    Target,
    Thermometer,
    TrendingUp,
    Truck,
    User,
    Users,
    Wallet,
    Wrench,
    X,
    Star,
    Syringe,
    CreditCard,
    Route,
};

// Le agrega `.icon` a todo objeto del catálogo que tenga `icono`, a cualquier
// profundidad (los módulos traen sub-permisos adentro).
const conIconos = (v) => {
    if (Array.isArray(v)) return v.map(conIconos);
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
        const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, conIconos(x)]));
        if (typeof v.icono === 'string') o.icon = ICONOS[v.icono];
        return o;
    }
    return v;
};

export const MODULE_MAP = conIconos(BASE);
export const MENU_GROUPS = conIconos(GRUPOS);
