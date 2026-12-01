import React, { useState, useEffect, useCallback } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { NotificationsProvider } from './context/NotificationsContext';
import { Register } from './pages/Register';
import { Login } from './pages/Login';
import { SelectRole } from './pages/SelectRole';
import { TeacherDashboard } from './pages/teacher/TeacherDashboard';
import { CreateLesson } from './pages/teacher/CreateLesson';
import { TeacherProfile } from './pages/teacher/TeacherProfile';
import { TeacherRates } from './pages/teacher/TeacherRates';
import { TeacherAvailability } from './pages/teacher/TeacherAvailability';
import { TeacherStats } from './pages/teacher/TeacherStats';
import { UserSupportPage } from './pages/support/UserSupportPage';
import { AdminSupportPage } from './pages/admin/AdminSupportPage';
import { TeacherTasksPage } from './pages/teacher/TeacherTasksPage';
import { StudentTasksPage } from './pages/student/StudentTasksPage';
import { StudentDashboard } from './pages/student/StudentDashboard';
import { LessonPage } from './pages/LessonPage';
import { LandingPage } from './pages/LandingPage';
import { PublicTeacherProfile } from './pages/teacher/PublicTeacherProfile';
import { PublicStudentProfile } from './pages/student/PublicStudentProfile';
import { AdminDashboard } from './pages/admin/AdminDashboard';
import { TeacherCatalog } from './pages/student/TeacherCatalog';
import { ProtectedRoute } from './components/ProtectedRoute';
import { RoleRoute } from './components/RoleRoute';
import { LoadingScreen } from './components/common/LoadingScreen';
import { AccountDisabledScreen } from './components/common/AccountDisabledScreen';

function AppContent() {
  const { user, userProfile, role, loading, isAccountDisabled, pendingGoogleUser } = useAuth();
  
  // Normalizar ruta inicial
  const getInitialPath = (): string => {
    const pathname = window.location.pathname;
    if (
      pathname === '/' ||
      pathname === '/register' ||
      pathname === '/login' ||
      pathname === '/select-role' ||
      pathname === '/teacher/dashboard' ||
      pathname === '/teacher/lessons/new' ||
      pathname === '/teacher/profile' ||
      pathname === '/teacher/rates' ||
      pathname === '/teacher/availability' ||
      pathname === '/teacher/stats' ||
      pathname === '/teacher/support' ||
      pathname === '/teacher/tasks' ||
      pathname === '/student/profile' ||
      pathname === '/profile' ||
      pathname === '/student/dashboard' ||
      pathname === '/student/support' ||
      pathname === '/student/tasks' ||
      pathname === '/admin/dashboard' ||
      pathname === '/admin/support' ||
      pathname.startsWith('/lesson/') ||
      pathname.startsWith('/teacher/') ||
      pathname.startsWith('/student/') ||
      pathname.startsWith('/admin/')
    ) {
      return pathname;
    }
    return '/';
  };

  const [currentPath, setCurrentPath] = useState<string>(getInitialPath);

  // Navegación segura con sincronización de historial
  const navigate = useCallback((to: string) => {
    if (window.location.pathname !== to) {
      window.history.pushState({}, '', to);
    }
    setCurrentPath(to);
  }, []);

  // Escuchar botón Atrás / Adelante del navegador
  useEffect(() => {
    const handlePopState = () => {
      setCurrentPath(getInitialPath());
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Manejo de redirecciones automáticas basadas en el estado de autenticación y rol
  useEffect(() => {
    if (loading) return;

    // Caso 1: Usuario autenticado sin rol guardado en Firestore (e.g. login nuevo con Google)
    if ((user || pendingGoogleUser) && !role && !userProfile) {
      if (currentPath !== '/select-role') {
        navigate('/select-role');
      }
      return;
    }

    // Caso 2: Usuario con rol verificado que entra a login, register, select-role o raíz
    // Si la cuenta está desactivada, no redirigir a los dashboards
    if (user && role && !isAccountDisabled) {
      if (
        currentPath === '/login' ||
        currentPath === '/register' ||
        currentPath === '/select-role' ||
        currentPath === '/'
      ) {
        if (role === 'teacher') {
          navigate('/teacher/dashboard');
        } else if (role === 'student') {
          navigate('/student/dashboard');
        } else if (role === 'admin') {
          navigate('/admin/dashboard');
        }
      }
      return;
    }

    // Caso 3: Usuario no autenticado intentando entrar a rutas protegidas
    if (!user && !pendingGoogleUser) {
      if (
        currentPath === '/teacher/dashboard' ||
        currentPath === '/teacher/lessons/new' ||
        currentPath === '/teacher/profile' ||
        currentPath === '/student/profile' ||
        currentPath === '/profile' ||
        currentPath === '/student/dashboard' ||
        currentPath === '/admin/dashboard' ||
        currentPath.startsWith('/lesson/') ||
        currentPath.startsWith('/teacher/') ||
        currentPath.startsWith('/student/') ||
        currentPath.startsWith('/admin/') ||
        currentPath === '/select-role'
      ) {
        navigate('/login');
      }
    }
  }, [user, userProfile, role, loading, isAccountDisabled, pendingGoogleUser, currentPath, navigate]);

  if (loading) {
    return <LoadingScreen message="Iniciando MusicKids..." />;
  }

  // Si el usuario autenticado tiene su cuenta desactivada, mostrar inmediatamente la pantalla de bloqueo
  if (user && isAccountDisabled) {
    return <AccountDisabledScreen onNavigate={navigate} />;
  }

  // Renderizar rutas dinámicas de clase: /lesson/:lessonId
  if (currentPath.startsWith('/lesson/')) {
    const lessonId = currentPath.replace('/lesson/', '').split('/')[0];
    return (
      <ProtectedRoute onRedirect={navigate}>
        <LessonPage lessonId={lessonId} onNavigate={navigate} />
      </ProtectedRoute>
    );
  }

  // Renderizar perfil público del profesor para el alumno: /teacher/:teacherId
  if (
    currentPath.startsWith('/teacher/') &&
    currentPath !== '/teacher/dashboard' &&
    currentPath !== '/teacher/lessons/new' &&
    currentPath !== '/teacher/profile' &&
    currentPath !== '/teacher/rates' &&
    currentPath !== '/teacher/availability' &&
    currentPath !== '/teacher/stats' &&
    currentPath !== '/teacher/support' &&
    currentPath !== '/teacher/tasks'
  ) {
    const teacherId = currentPath.replace('/teacher/', '').split('/')[0];
    return (
      <ProtectedRoute onRedirect={navigate}>
        <PublicTeacherProfile teacherId={teacherId} onNavigate={navigate} />
      </ProtectedRoute>
    );
  }

  // Renderizar perfil del alumno en modo solo lectura para el profesor: /student/:studentId
  if (
    currentPath.startsWith('/student/') &&
    currentPath !== '/student/dashboard' &&
    currentPath !== '/student/profile' &&
    currentPath !== '/student/teachers' &&
    currentPath !== '/student/support' &&
    currentPath !== '/student/tasks'
  ) {
    const studentId = currentPath.replace('/student/', '').split('/')[0];
    return (
      <ProtectedRoute onRedirect={navigate}>
        <PublicStudentProfile studentId={studentId} onNavigate={navigate} />
      </ProtectedRoute>
    );
  }

  // Renderizar la vista correspondiente a la ruta actual
  switch (currentPath) {
    case '/register':
      return <Register onNavigate={navigate} />;

    case '/login':
      return <Login onNavigate={navigate} />;

    case '/select-role':
      return <SelectRole onNavigate={navigate} />;

    case '/teacher/dashboard':
      return (
        <RoleRoute allowedRole="teacher" onRedirect={navigate}>
          <TeacherDashboard onNavigate={navigate} />
        </RoleRoute>
      );

    case '/teacher/lessons/new':
      return (
        <RoleRoute allowedRole="teacher" onRedirect={navigate}>
          <CreateLesson onNavigate={navigate} />
        </RoleRoute>
      );

    case '/teacher/profile':
      return (
        <RoleRoute allowedRole="teacher" onRedirect={navigate}>
          <TeacherProfile onNavigate={navigate} />
        </RoleRoute>
      );

    case '/teacher/rates':
      return (
        <RoleRoute allowedRole="teacher" onRedirect={navigate}>
          <TeacherRates onNavigate={navigate} />
        </RoleRoute>
      );

    case '/teacher/availability':
      return (
        <RoleRoute allowedRole="teacher" onRedirect={navigate}>
          <TeacherAvailability onNavigate={navigate} />
        </RoleRoute>
      );

    case '/teacher/stats':
      return (
        <RoleRoute allowedRole="teacher" onRedirect={navigate}>
          <TeacherStats onNavigate={navigate} />
        </RoleRoute>
      );

    case '/teacher/support':
      return (
        <RoleRoute allowedRole="teacher" onRedirect={navigate}>
          <UserSupportPage onNavigate={navigate} />
        </RoleRoute>
      );

    case '/teacher/tasks':
      return (
        <RoleRoute allowedRole="teacher" onRedirect={navigate}>
          <TeacherTasksPage onNavigate={navigate} />
        </RoleRoute>
      );

    case '/student/support':
      return (
        <RoleRoute allowedRole="student" onRedirect={navigate}>
          <UserSupportPage onNavigate={navigate} />
        </RoleRoute>
      );

    case '/student/tasks':
      return (
        <RoleRoute allowedRole="student" onRedirect={navigate}>
          <StudentTasksPage onNavigate={navigate} />
        </RoleRoute>
      );

    case '/student/profile':
      return (
        <RoleRoute allowedRole="student" onRedirect={navigate}>
          <TeacherProfile onNavigate={navigate} />
        </RoleRoute>
      );

    case '/profile':
      if (role === 'admin') {
        return (
          <RoleRoute allowedRole="admin" onRedirect={navigate}>
            <AdminDashboard onNavigate={navigate} />
          </RoleRoute>
        );
      }
      if (role === 'teacher') {
        return (
          <RoleRoute allowedRole="teacher" onRedirect={navigate}>
            <TeacherProfile onNavigate={navigate} />
          </RoleRoute>
        );
      }
      return (
        <RoleRoute allowedRole="student" onRedirect={navigate}>
          <TeacherProfile onNavigate={navigate} />
        </RoleRoute>
      );

    case '/student/dashboard':
      return (
        <RoleRoute allowedRole="student" onRedirect={navigate}>
          <StudentDashboard onNavigate={navigate} />
        </RoleRoute>
      );

    case '/student/teachers':
      return (
        <RoleRoute allowedRole="student" onRedirect={navigate}>
          <TeacherCatalog onNavigate={navigate} />
        </RoleRoute>
      );

    case '/admin/dashboard':
      return (
        <RoleRoute allowedRole="admin" onRedirect={navigate}>
          <AdminDashboard onNavigate={navigate} />
        </RoleRoute>
      );

    case '/admin/support':
      return (
        <RoleRoute allowedRole="admin" onRedirect={navigate}>
          <AdminSupportPage onNavigate={navigate} />
        </RoleRoute>
      );

    case '/':
    default:
      return <LandingPage onNavigate={navigate} />;
  }
}

export default function App() {
  return (
    <AuthProvider>
      <NotificationsProvider>
        <AppContent />
      </NotificationsProvider>
    </AuthProvider>
  );
}
