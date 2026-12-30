import PushControl, {removeCurrentPush} from './components/PushControl';
import React, { useState, useEffect, useRef } from 'react';
import {
  LogOut, Cpu, BarChart3, Calendar, Sliders, FolderOpen,
  Wrench, Box, Tv, Shield, Search, ChevronLeft, ChevronRight, Smartphone, AlertTriangle, Activity
} from 'lucide-react';
import { api, getAuthToken, clearAuthToken } from './api';
import Login from './components/Login';
import DirectionView from './components/DirectionView';
import ChefView from './components/ChefView';
import AtelierSuivi from './components/AtelierSuivi';
import BeView from './components/BeView';
import OperateurView from './components/OperateurView';
import DirectorOperatorPanel from './components/DirectorOperatorPanel';
import TvView from './components/TvView';

class ViewErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Erreur d\'affichage' };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="p-6 rounded-lg bg-red-950/40 border border-red-500/40 text-red-200 text-xs space-y-2">
          <div className="font-semibold">Une erreur d'affichage est survenue :</div>
          <div className="font-mono-num text-red-300">{this.state.message}</div>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="px-3 py-1.5 rounded bg-red-600 text-white font-semibold cursor-pointer"
          >
            Recharger la vue
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Un panneau déjà ouvert reste monté (juste caché) quand on va ailleurs :
// on retrouve exactement où on en était (chat, formulaire, filtres, brouillon 3D...).
function Pane({ active, children }) {
  // Au retour sur le panneau : prévenir les vues 3D (canvas) de recalculer leur taille,
  // car pendant qu'elles étaient cachées la fenêtre a pu changer de dimensions.
  useEffect(() => {
    if (!active) return undefined;
    const t = setTimeout(() => { try { window.dispatchEvent(new Event('resize')); } catch {} }, 60);
    return () => clearTimeout(t);
  }, [active]);
  return (
    <div
      style={active ? undefined : { display: 'none' }}
      aria-hidden={active ? undefined : true}
    >
      {children}
    </div>
  );
}

function defaultTabForRole(role) {
  if (role === 'directeur') return 'overview';
  if (role === 'chef') return 'chef';
  if (role === 'be') return 'be';
  if (role === 'tv') return 'tv';
  return 'operateur';
}

function freshChatId() { return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`; }

export default function App() {
  const [user, setUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [syncError, setSyncError] = useState('');
  const [state, setState] = useState({ users: [], machines: [], pieces: [], pannes: [], auditLogs: [] });
  const [tab, setTab] = useState('overview');
  const [chefNavigation,setChefNavigation]=useState(null);
  const [directionFocusPiece,setDirectionFocusPiece]=useState(null);
  // Panneaux déjà ouverts pendant cette session : ils restent montés pour ne rien perdre.
  const [visitedTabs, setVisitedTabs] = useState({ overview: true });
  const [directionProposal, setDirectionProposal] = useState(null);
  const [directionChats, setDirectionChats] = useState([]);
  const [directionChatId, setDirectionChatId] = useState('');
  const [directionChatsLoading, setDirectionChatsLoading] = useState(false), [directionChatsError, setDirectionChatsError] = useState('');
  const [directionDrafts, setDirectionDrafts] = useState({});
  const directionMessages = directionChats.find(chat => chat.id === directionChatId)?.messages || [];
  const setDirectionMessages = update => { const id = directionChatId; setDirectionChats(chats => chats.map(chat => chat.id === id ? { ...chat, messages: typeof update === 'function' ? update(chat.messages) : update } : chat)); };
  function selectDirectionChat(id) { setDirectionChatId(id); try { localStorage.setItem(`atelier_direction_selected_${user.id}`,id); } catch {} }
  function newDirectionChat() { const id = freshChatId(); setDirectionChats(chats => [...chats, { id, messages: [] }]); selectDirectionChat(id); }
  function updateDirectionDraft(id, value) {
    setDirectionDrafts(previous => {
      const next={...previous}; if(value) next[id]=value; else delete next[id];
      try { localStorage.setItem(`atelier_direction_drafts_${user.id}`,JSON.stringify(next)); } catch {}
      return next;
    });
  }
  async function renameDirectionChat(id, title) {
    const chat=directionChats.find(c=>c.id===id);
    if(chat?.messages.some(m=>m.role==='assistant')) await api(`/api/direction/conversations/${encodeURIComponent(id)}`, 'PATCH', {title});
    setDirectionChats(chats=>chats.map(c=>c.id===id?{...c,title}:c));
  }
  async function deleteDirectionChat(id) {
    const chat=directionChats.find(c=>c.id===id);
    if(chat?.messages.some(m=>m.role==='assistant')) { try { await api(`/api/direction/conversations/${encodeURIComponent(id)}`, 'DELETE'); } catch(e) { if(e.status!==404) throw e; } }
    updateDirectionDraft(id,'');
    const remaining=directionChats.filter(c=>c.id!==id);
    if(!remaining.length){const next={id:freshChatId(),messages:[]};setDirectionChats([next]);selectDirectionChat(next.id)}
    else {setDirectionChats(remaining);if(directionChatId===id)selectDirectionChat(remaining[0].id)}
  }
  function resetDirectionChats() { setDirectionChats([]); setDirectionChatId(''); setDirectionDrafts({}); setDirectionChatsError(''); }
  const [collapsed, setCollapsed] = useState(false);
  const [search, setSearch] = useState('');
  const [clock, setClock] = useState(new Date().toLocaleTimeString('fr-FR'));
  const searchInputRef = useRef(null);

  async function reload() {
    try {
      const data = await api('/api/state');
      setSyncError('');
      setState(data);
      // Sync live user info (so renames or role updates reflect immediately)
      if (data.currentUser) {
        setUser(prev => {
          if (!prev) return data.currentUser;
          if (
            prev.nom !== data.currentUser.nom ||
            prev.role !== data.currentUser.role ||
            prev.username !== data.currentUser.username
          ) {
            return data.currentUser;
          }
          return prev;
        });
      }
    } catch (err) {
      if (err?.status === 401) {
        clearAuthToken();
        setUser(null);
      } else {
        setSyncError(err?.message || 'Connexion serveur temporairement interrompue...');
      }
    }
  }

  // Restore session on page refresh (F5)
  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }
    api('/api/me')
      .then(res => {
        if (res.user) {
          setUser(res.user);
          const dt = defaultTabForRole(res.user.role);
          setTab(dt);
          setVisitedTabs({ [dt]: true });
        }
      })
      .catch(err => {
        if (err?.status === 401) clearAuthToken();
      })
      .finally(() => setAuthChecking(false));
  }, []);

  // Clock + Ctrl+K shortcut
  useEffect(() => {
    const t = setInterval(() => setClock(new Date().toLocaleTimeString('fr-FR')), 1000);
    const onKeyDown = e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearInterval(t);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    reload();
    const timer = setInterval(reload, 10000);
    return () => clearInterval(timer);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id || user.role !== 'directeur') return;
    let alive = true; setDirectionChatsLoading(true); setDirectionChatsError('');
    let localDrafts={}, selected='';
    try { const raw=JSON.parse(localStorage.getItem(`atelier_direction_drafts_${user.id}`)||'{}'); if(raw&&typeof raw==='object'&&!Array.isArray(raw)) for(const [id,text] of Object.entries(raw)) if(/^[a-zA-Z0-9_-]{1,80}$/.test(id)&&typeof text==='string'&&text.trim())localDrafts[id]=text.slice(0,2000); selected=localStorage.getItem(`atelier_direction_selected_${user.id}`)||''; } catch {}
    setDirectionDrafts(localDrafts);
    api('/api/direction/conversations').then(data => {
      if (!alive) return;
      const chats = Array.isArray(data.chats) ? data.chats : [];
      for(const id of Object.keys(localDrafts)) if(!chats.some(c=>c.id===id)) chats.unshift({id,messages:[]});
      if(!chats.length) chats.push({id:freshChatId(),messages:[]});
      setDirectionChats(chats); setDirectionChatId(chats.some(c=>c.id===selected)?selected:chats[0].id);
    }).catch(() => {
      if (!alive) return;
      const ids=Object.keys(localDrafts),id=ids.includes(selected)?selected:(ids[0]||freshChatId()); setDirectionChats((ids.length?ids:[id]).map(id=>({id,messages:[]}))); setDirectionChatId(id);
      setDirectionChatsError('Historique indisponible : les anciennes discussions ne sont pas chargées.');
    }).finally(() => { if (alive) setDirectionChatsLoading(false); });
    return () => { alive = false; };
  }, [user?.id, user?.role]);

  function handleLogin(u) {
    setDirectionProposal(null);
    resetDirectionChats();
    setUser(u);
    const dt = defaultTabForRole(u.role);
    setTab(dt);
    setVisitedTabs({ [dt]: true });
  }

  // Toute navigation passe ici : le panneau visité reste monté (caché) ensuite.
  function goTab(id) {
    setVisitedTabs(v => (v[id] ? v : { ...v, [id]: true }));
    setTab(id);
  }

  async function handleLogout() {
    await Promise.race([removeCurrentPush(),new Promise(resolve=>setTimeout(resolve,2000))]);
    try { await api('/api/logout', 'POST'); } catch {}
    clearAuthToken();setDirectionProposal(null);setChefNavigation(null);setDirectionFocusPiece(null);resetDirectionChats();setUser(null);
  }

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#0B0F14] text-slate-300 flex items-center justify-center text-xs font-mono-num">
        Chargement de la session...
      </div>
    );
  }

  if (!user) return <Login onLogin={handleLogin} />;

  const isDir = user.role === 'directeur';
  const openPannesCount = (state.pannes || []).filter(p => p.statut === 'Ouverte').length;

  const navGroups = isDir ? [
    {
      title: 'PILOTAGE',
      items: [
        ['overview', "Vue d'ensemble", BarChart3],
        ['pilotage', 'Pilotage & TRS', Activity],
        ['suivi-of', 'Suivi des OF', FolderOpen],
        ['planning', 'Planning atelier', Calendar],
        ['simulator', 'Simulateur What-If', Sliders],
        ['dossiers', 'Dossiers & Clôture', FolderOpen]
      ]
    },
    {
      title: 'ATELIER',
      items: [
        ['chef', "Chef d'atelier", Wrench],
        ['operator-desks', 'Postes opérateurs', Smartphone],
        ['be', "Bureau d'études", Box],
        ['tv', 'Écran TV', Tv]
      ]
    },
    {
      title: 'ADMINISTRATION',
      items: [
        ['tokens', 'Tokens IA', Cpu],
        ['admin', 'Comptes & Audit', Shield]
      ]
    }
  ] : user.role === 'chef' ? [
    { title: 'ATELIER', items: [['chef', "Chef d'atelier", Wrench], ['tv', 'Écran TV', Tv]] }
  ] : user.role === 'be' ? [
    { title: 'INGÉNIERIE', items: [['be', "Bureau d'études", Box]] }
  ] : user.role === 'tv' ? [
    { title: 'AFFICHAGE', items: [['tv', 'Écran TV', Tv]] }
  ] : [
    { title: 'POSTE', items: [['operateur', 'Poste Opérateur', Smartphone], ['tv', 'Écran TV', Tv]] }
  ];

  const allItems = navGroups.flatMap(g => g.items);
  const activeLabel = allItems.find(([id]) => id === tab)?.[1] || "Vue d'ensemble";

  return (
    <div className="app-shell min-h-screen bg-cyber-grid text-slate-100 flex flex-col md:flex-row">
      {/* DESKTOP SIDEBAR */}
      <aside className={`hidden md:flex flex-col shrink-0 bg-[#0B0F14] border-r border-[#1E2A38] transition-all duration-200 ${collapsed ? 'w-16' : 'w-56'}`}>
        <div className="h-12 px-4 border-b border-[#1E2A38] flex items-center justify-between">
          {!collapsed && (
            <div className="flex items-center gap-2 font-semibold text-xs tracking-wider text-white">
              <Cpu className="w-4 h-4 text-[#22D3EE]" />
              <span>ATELIER MANAGER</span>
            </div>
          )}
          <button onClick={() => setCollapsed(!collapsed)} className="p-1 rounded hover:bg-[#111821] text-slate-400 cursor-pointer">
            {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        <div className="flex-1 py-4 px-2.5 space-y-5 overflow-y-auto">
          {navGroups.map(g => (
            <div key={g.title}>
              {!collapsed && <div className="px-2.5 mb-1.5 text-[11px] font-semibold tracking-widest text-slate-500">{g.title}</div>}
              <div className="space-y-0.5">
                {g.items.map(([id, label, Icon]) => {
                  const active = tab === id;
                  return (
                    <button
                      key={id}
                      onClick={() => goTab(id)}
                      className={`w-full px-2.5 py-2 rounded-[6px] text-xs font-medium flex items-center gap-2.5 transition cursor-pointer ${
                        active
                          ? 'bg-[#22D3EE]/10 text-[#22D3EE] border border-[#22D3EE]/30 shadow-[0_0_12px_rgba(34,211,238,0.12)]'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-[#111821] border border-transparent'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      {!collapsed && <span className="truncate">{label}</span>}
                      {!collapsed && id === 'chef' && openPannesCount > 0 && (
                        <span className="ml-auto px-1.5 py-0.5 rounded bg-red-500/20 text-red-400 text-[11px] font-mono-num">
                          {openPannesCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="p-2.5 border-t border-[#1E2A38]">
          <button
            onClick={handleLogout}
            className="w-full px-2.5 py-2 rounded-[6px] text-xs text-slate-400 hover:text-white hover:bg-[#111821] flex items-center gap-2.5 cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!collapsed && <span>Déconnexion</span>}
          </button>
        </div>
      </aside>

      {/* MAIN COLUMN */}
      <div className="app-main-column flex-1 min-w-0 flex flex-col pb-16 md:pb-0">
        {/* SLIM HEADER */}
        <header className="app-header h-12 bg-[#0B0F14]/90 backdrop-blur border-b border-[#1E2A38] px-4 flex items-center justify-between gap-3 sticky top-0 z-40">
          <div className="flex items-center gap-3 min-w-0">
            <div className="text-xs text-slate-100 font-medium truncate">
              {activeLabel}
            </div>
            {openPannesCount > 0 && (
              <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px] font-medium">
                <AlertTriangle className="w-3 h-3" /> {openPannesCount} panne(s)
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden sm:flex items-center gap-2 bg-[#111821] border border-[#1E2A38] rounded-[6px] px-2.5 py-1 text-xs text-slate-400">
              <Search className="w-3.5 h-3.5" />
              <input
                ref={searchInputRef}
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Rechercher un OF, une pièce..."
                className="bg-transparent text-slate-200 placeholder-slate-500 focus:outline-none w-40"
              />
              <kbd className="text-[11px] px-1 py-0.5 rounded bg-[#0B0F14] border border-[#1E2A38] font-mono-num">Ctrl K</kbd>
            </div>
            {user.role !== 'tv' && <PushControl user={user} />}
            <span className="px-2 py-0.5 rounded-[6px] bg-[#22D3EE]/10 border border-[#22D3EE]/30 text-[#22D3EE] text-xs font-medium">
              {user.nom}
            </span>
            <button
              onClick={handleLogout}
              className="md:hidden p-1.5 rounded-[6px] border border-[#1E2A38] text-slate-400 hover:text-white"
              title="Déconnexion"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
            <span className="hidden sm:inline text-xs font-mono-num text-slate-400">{clock}</span>
          </div>
        </header>

        {/* CONTENT */}
        <main className="flex-1 p-4 md:p-6 max-w-[1440px] w-full mx-auto">
          {syncError && (
            <div className="mb-3 px-3 py-2 rounded-[6px] bg-amber-500/10 border border-amber-500/40 text-amber-300 text-xs flex items-center justify-between gap-2">
              <span>{syncError}</span>
              <button type="button" onClick={reload} className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 font-semibold cursor-pointer">
                Réessayer
              </button>
            </div>
          )}
          {/* CHAQUE PANNEAU VISITÉ RESTE MONTÉ (simplement caché) : on retrouve exactement
              où on en était en revenant dessus (chat, formulaire, filtres, dessin 3D...). */}
          {isDir && ['overview', 'pilotage', 'planning', 'simulator', 'dossiers', 'admin', 'tokens'].map(pane => visitedTabs[pane] && (
            <Pane key={pane} active={tab === pane}>
              <ViewErrorBoundary>
                <DirectionView state={state} user={user} reload={reload} activePanel={pane} search={search} onOpenPlanning={() => goTab('planning')} directionProposal={directionProposal} directionMessages={directionMessages} setDirectionMessages={setDirectionMessages} directionChats={directionChats} directionChatId={directionChatId} directionChatsLoading={directionChatsLoading} directionChatsError={directionChatsError} directionDraft={directionDrafts[directionChatId]||''} onChangeDirectionDraft={value=>updateDirectionDraft(directionChatId,value)} onSelectDirectionChat={selectDirectionChat} onNewDirectionChat={newDirectionChat} onRenameDirectionChat={renameDirectionChat} onDeleteDirectionChat={deleteDirectionChat} onDirectionProposal={proposal=>{setDirectionProposal(proposal);goTab('planning')}} onOpenTokens={() => goTab('tokens')} onOpenChef={() => goTab('chef')} focusPieceRequest={directionFocusPiece} />
              </ViewErrorBoundary>
            </Pane>
          ))}
          {isDir && visitedTabs['operator-desks'] && <Pane active={tab === 'operator-desks'}><ViewErrorBoundary><DirectorOperatorPanel state={state} reload={reload} /></ViewErrorBoundary></Pane>}
          {isDir && visitedTabs['suivi-of'] && <Pane active={tab === 'suivi-of'}><ViewErrorBoundary><AtelierSuivi state={state} user={user} reload={reload} onOrder={id=>{setChefNavigation({id,at:Date.now()});goTab('chef')}} onPlanning={id=>{setDirectionFocusPiece(id?{id,at:Date.now()}:null);goTab('planning')}} /></ViewErrorBoundary></Pane>}
          {visitedTabs.chef && (
            <Pane active={tab === 'chef'}>
              <ViewErrorBoundary>
                <ChefView state={state} user={user} reload={reload} search={search} navigation={chefNavigation} />
              </ViewErrorBoundary>
            </Pane>
          )}
          {visitedTabs.be && (
            <Pane active={tab === 'be'}>
              <ViewErrorBoundary>
                <BeView state={state} user={user} reload={reload} />
              </ViewErrorBoundary>
            </Pane>
          )}
          {visitedTabs.operateur && (
            <Pane active={tab === 'operateur'}>
              <ViewErrorBoundary>
                <OperateurView state={state} user={user} reload={reload} />
              </ViewErrorBoundary>
            </Pane>
          )}
          {/* TV = affichage pur (aucune saisie) : elle s'arrête quand on la quitte,
              pour ne pas interroger le serveur en arrière-plan pour rien. */}
          {tab === 'tv' && (
            <Pane active>
              <ViewErrorBoundary>
                <TvView state={state} />
              </ViewErrorBoundary>
            </Pane>
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM BAR */}
      <nav className="app-mobile-nav md:hidden fixed bottom-0 inset-x-0 bg-[#0B0F14] border-t border-[#1E2A38] flex overflow-x-auto px-1 py-1.5 gap-0.5 z-40">
        {allItems.map(([id, label, Icon]) => {
          const short = id === 'tv' ? 'TV' : id === 'admin' ? 'Admin' : label.split(' ')[0];
          return (
            <button
              key={id}
              onClick={() => goTab(id)}
              className={`flex flex-col items-center shrink-0 gap-0.5 px-2.5 py-1 text-[11px] ${tab === id ? 'text-[#22D3EE]' : 'text-slate-400'}`}
            >
              <Icon className="w-4 h-4" />
              <span className="whitespace-nowrap">{short}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
