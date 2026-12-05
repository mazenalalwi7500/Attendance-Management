// js/dashboard.js
// Dashboard Logic & Firebase Integration (100% Unified with Master Admin & Employee Android App)

import { auth, db, secondaryAuth } from './firebase-config.js';
import {
    onAuthStateChanged,
    signOut,
    createUserWithEmailAndPassword
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
    collection,
    doc,
    setDoc,
    getDoc,
    updateDoc,
    addDoc,
    query,
    where,
    onSnapshot,
    serverTimestamp,
    limit
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

document.addEventListener('DOMContentLoaded', () => {
    let currentOrgCode = (localStorage.getItem('orgCode') || '').trim().toUpperCase();
    let employeesCache = new Map();
    let allEmployeesList = [];
    let currentOrgMaxEmployees = 0;
    let isLifetimeOrg = localStorage.getItem('isLifetime') === 'true';
    let currentOrgFeatures = {
        allowLeaveRequests: true,
        allowExcelExport: true,
        allowAnnouncements: true
    };
    let latestAttendanceRecords = [];

    // إدارة اشتراكات Realtime Listeners للحد من استهلاك الذاكرة وحفظ موارد المتصفح والسيرفر
    const activeUnsubscribes = [];
    function registerUnsub(unsub) {
        if (typeof unsub === 'function') activeUnsubscribes.push(unsub);
    }
    function cleanupListeners() {
        while (activeUnsubscribes.length > 0) {
            const u = activeUnsubscribes.pop();
            try { u(); } catch (_) {}
        }
    }
    window.addEventListener('beforeunload', cleanupListeners);

    // دالة Debounce لتسريع البحث وحماية المتصفح من كثرة الـ Re-renderings أثناء الكتابة
    function debounce(func, wait = 140) {
        let timeout;
        return function(...args) {
            clearTimeout(timeout);
            timeout = setTimeout(() => func.apply(this, args), wait);
        };
    }

    // التحقق مما إذا كان ترخيص المؤسسة مدى الحياة (مملوك بالكامل)
    function isLifetimeLicense(orgData) {
        if (!orgData) return false;
        const subObj = orgData.subscription || {};
        return (
            orgData.isLifetime === true ||
            orgData.licenseType === 'lifetime' ||
            subObj.isLifetime === true ||
            subObj.licenseType === 'lifetime'
        );
    }

    // تحديث شارة حد الموظفين في قسم إدارة الموظفين (تم إلغاء عرضها بناءً على طلب المستخدم)
    function updateEmployeeLimitBadge() {
        const badge = document.getElementById('empLimitBadge');
        if (badge) {
            badge.textContent = '';
            badge.style.display = 'none';
        }
    }

    // نظام إشعارات حديث وواضح (Toast Notification)
    function showToast(message, type = 'info') {
        const container = document.getElementById('toastContainer');
        if (!container) return;
        const toast = document.createElement('div');
        toast.className = `toast-msg ${type}`;
        toast.textContent = message;
        container.appendChild(toast);
        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transition = 'opacity 0.2s ease';
            setTimeout(() => toast.remove(), 220);
        }, 4000);
    }

    // تاريخ اليوم بصيغة YYYY-MM-DD
    function getTodayIsoDate() {
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    }

    // تنسيق الطابع الزمني أو النص إلى تاريخ ووقت مقروءين
    function formatDateAndTime(tsOrDate, fallbackTime = '') {
        let dateStr = '-';
        let timeStr = fallbackTime || '-';

        if (!tsOrDate) return { dateStr, timeStr };

        let dateObj = null;
        if (typeof tsOrDate.toDate === 'function') {
            dateObj = tsOrDate.toDate();
        } else if (tsOrDate.seconds) {
            dateObj = new Date(tsOrDate.seconds * 1000);
        } else if (typeof tsOrDate === 'number') {
            dateObj = new Date(tsOrDate);
        } else if (typeof tsOrDate === 'string') {
            if (/^\d{4}-\d{2}-\d{2}$/.test(tsOrDate.trim())) {
                dateStr = tsOrDate.trim();
                return { dateStr, timeStr };
            }
            const parsed = new Date(tsOrDate);
            if (!isNaN(parsed.getTime())) {
                dateObj = parsed;
            } else {
                dateStr = tsOrDate;
                return { dateStr, timeStr };
            }
        }

        if (dateObj) {
            dateStr = dateObj.toLocaleDateString('ar-SA');
            if (!fallbackTime) {
                timeStr = dateObj.toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' });
            }
        }
        return { dateStr, timeStr };
    }

    // فحص ما إذا كان السجل يخص اليوم الحالي
    function isRecordFromToday(record) {
        const todayIso = getTodayIsoDate();
        const now = new Date();

        if (record.isoDate && String(record.isoDate).trim().startsWith(todayIso)) {
            return true;
        }
        if (record.date) {
            const dStr = String(record.date).trim();
            if (dStr.startsWith(todayIso)) return true;
            if (
                dStr === now.toLocaleDateString('ar-SA') ||
                dStr === now.toLocaleDateString('ar-EG') ||
                dStr === now.toLocaleDateString('en-CA') ||
                dStr === now.toLocaleDateString('en-US')
            ) {
                return true;
            }
        }
        const ts = record.timestamp || record.createdAt || record.checkInTimestamp;
        if (ts) {
            let dateObj = null;
            if (typeof ts.toDate === 'function') {
                dateObj = ts.toDate();
            } else if (ts.seconds) {
                dateObj = new Date(ts.seconds * 1000);
            } else {
                const parsed = new Date(ts);
                if (!isNaN(parsed.getTime())) dateObj = parsed;
            }
            if (dateObj) {
                return (
                    dateObj.getFullYear() === now.getFullYear() &&
                    dateObj.getMonth() === now.getMonth() &&
                    dateObj.getDate() === now.getDate()
                );
            }
        }
        return false;
    }

    // فحص ما إذا كان السجل يخص الشهر الميلادي الحالي (لحساب مستحقات الساعات)
    function isRecordFromCurrentMonth(record) {
        if (!record) return false;
        const now = new Date();
        const year = now.getFullYear();
        const month = now.getMonth();
        const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}`;

        if (record.isoDate && String(record.isoDate).trim().startsWith(monthPrefix)) {
            return true;
        }
        if (record.date) {
            const dStr = String(record.date).trim();
            if (dStr.startsWith(monthPrefix)) return true;
        }
        const ts = record.timestamp || record.createdAt || record.checkInTimestamp || record.checkOutTimestamp;
        if (ts) {
            let dateObj = null;
            if (typeof ts.toDate === 'function') {
                dateObj = ts.toDate();
            } else if (ts.seconds) {
                dateObj = new Date(ts.seconds * 1000);
            } else {
                const parsed = new Date(ts);
                if (!isNaN(parsed.getTime())) dateObj = parsed;
            }
            if (dateObj) {
                return (
                    dateObj.getFullYear() === year &&
                    dateObj.getMonth() === month
                );
            }
        }
        return false;
    }

    // ترجمة حالات الحضور من تطبيق الأندرويد إلى العربية
    function translateAttendanceStatus(status, type) {
        if (!status) {
            return type === 'CHECK_OUT' || type === 'check_out' ? 'انصراف' : 'حاضر';
        }
        const s = String(status).toLowerCase().trim();
        const map = {
            'present': 'حاضر',
            'on_time': 'حاضر في الوقت',
            'late': 'متأخر',
            'absent': 'غائب',
            'checked_in': 'حاضر',
            'checked_out': 'منصرف',
            'early_leave': 'انصراف مبكر',
            'excused': 'بعذر',
            'on_leave': 'في إجازة'
        };
        return map[s] || status;
    }

    // ترجمة نوع طلب الإجازة / العذر إلى العربية
    function translateLeaveType(type) {
        if (!type) return 'طلب إجازة / عذر';
        const t = String(type).toLowerCase().trim();
        const map = {
            'annual': 'إجازة سنوية',
            'sick': 'إجازة مرضية',
            'emergency': 'إجازة اضطرارية',
            'unpaid': 'إجازة بدون راتب',
            'excuse': 'عذر تأخير / غياب',
            'permission': 'استئذان',
            'early_leave': 'استئذان انصراف مبكر',
            'late_excuse': 'عذر تأخير',
            'other': 'طلب إداري آخر'
        };
        return map[t] || type;
    }

    // ترجمة حالة طلب الإجازة إلى العربية
    function translateLeaveStatus(status) {
        if (!status) return 'قيد المراجعة';
        const s = String(status).toLowerCase().trim();
        if (s === 'approved' || s === 'accepted' || s === 'مقبول') return 'مقبول';
        if (s === 'rejected' || s === 'declined' || s === 'مرفوض') return 'مرفوض';
        return 'قيد المراجعة';
    }

    // ترجمة نوع التنبيه الأمني إلى العربية بأسلوب مهني واحترافي
    function translateAlertType(alertType) {
        if (!alertType) return 'محاولة رصد مكاني غير موثوقة';
        const a = String(alertType).toUpperCase().trim();
        const map = {
            'MOCK_LOCATION': 'تحديد موقع عبر تطبيقات المحاكاة المكانية',
            'FAKE_GPS': 'محاولة استخدام إحداثيات موقع مصطنعة',
            'GPS_SPOOFING': 'تزييف الإحداثيات الجغرافية عبر برمجيات وسيطة',
            'DEVICE_MISMATCH': 'محاولة تسجيل دخول من جهاز غير مقترن',
            'UNAUTHORIZED_DEVICE': 'استخدام جهاز غير مصرح به للموظف',
            'OUTSIDE_GEOFENCE': 'محاولة تسجيل حضور خارج نطاق المقر المعتمد',
            'ROOT_DETECTED': 'بيئة تشغيل غير آمنة / تعديل صلاحيات النظام',
            'EMULATOR_DETECTED': 'تشغيل التطبيق من خلال محاكي افتراضي',
            'TIME_MANIPULATION': 'تعديل يدوي لوقت وتاريخ الجهاز'
        };
        return map[a] || alertType;
    }

    // ترجمة مستوى خطورة التنبيه الأمني إلى العربية
    function translateSeverity(severity) {
        const s = String(severity || 'high').toLowerCase().trim();
        if (s === 'critical' || s === 'حرج') return { label: 'حرج جداً', color: 'var(--danger)' };
        if (s === 'high' || s === 'عالي') return { label: 'عالي الخطورة', color: 'var(--danger)' };
        if (s === 'medium' || s === 'متوسط') return { label: 'متوسط الأهمية', color: '#FFB300' };
        if (s === 'low' || s === 'منخفض') return { label: 'اعتيادي', color: 'var(--neon-cyan)' };
        return { label: severity || 'عالي الخطورة', color: 'var(--danger)' };
    }

    // الاستجابة الفورية لمفاتيح الخواص المحددة من الإدارة العامة للمنظومة
    function applyFeatureFlagsToUI(featuresObj) {
        const f = featuresObj || {};
        const allowLeaveRequests = f.allowLeaveRequests !== false;
        const allowExcelExport = f.allowExcelExport !== false;
        const allowAnnouncements = f.allowAnnouncements !== false;

        currentOrgFeatures = {
            allowLeaveRequests,
            allowExcelExport,
            allowAnnouncements
        };

        // 1) طلبات الإجازات والأعذار (allowLeaveRequests)
        const leavesLockBanner = document.getElementById('leavesFeatureLockBanner');
        const leavesWrapper = document.getElementById('leavesContentWrapper');
        const leavesNavItem = document.querySelector('.nav-links li[data-target="leaves-section"]');
        if (leavesLockBanner) {
            leavesLockBanner.style.display = allowLeaveRequests ? 'none' : 'block';
        }
        if (leavesWrapper) {
            if (allowLeaveRequests) {
                leavesWrapper.classList.remove('feature-disabled-overlay');
            } else {
                leavesWrapper.classList.add('feature-disabled-overlay');
            }
        }
        if (leavesNavItem) {
            leavesNavItem.textContent = allowLeaveRequests
                ? 'الإجازات والاستئذانات'
                : 'الإجازات والاستئذانات (غير مشمول)';
        }

        // 2) تصدير تقارير Excel / CSV (allowExcelExport)
        const exportExcelBtn = document.getElementById('exportExcelBtn');
        const excelLockBanner = document.getElementById('excelFeatureLockBanner');
        if (exportExcelBtn) {
            exportExcelBtn.disabled = !allowExcelExport;
            exportExcelBtn.textContent = allowExcelExport
                ? 'تصدير التقرير المعتمد (Excel / CSV)'
                : 'تصدير التقارير (غير مشمول في الاشتراك)';
        }
        if (excelLockBanner) {
            excelLockBanner.style.display = allowExcelExport ? 'none' : 'block';
        }

        // 3) التعاميم الإدارية (allowAnnouncements)
        const announcementsLockBanner = document.getElementById('announcementsFeatureLockBanner');
        const announcementsFormWrapper = document.getElementById('announcementsFormWrapper');
        const publishAnnouncementBtn = document.getElementById('publishAnnouncementBtn');
        const clearAnnouncementBtn = document.getElementById('clearAnnouncementBtn');
        const announcementsNavItem = document.querySelector('.nav-links li[data-target="announcements-section"]');

        if (announcementsLockBanner) {
            announcementsLockBanner.style.display = allowAnnouncements ? 'none' : 'block';
        }
        if (announcementsFormWrapper) {
            if (allowAnnouncements) {
                announcementsFormWrapper.classList.remove('feature-disabled-overlay');
            } else {
                announcementsFormWrapper.classList.add('feature-disabled-overlay');
            }
        }
        if (publishAnnouncementBtn) publishAnnouncementBtn.disabled = !allowAnnouncements;
        if (clearAnnouncementBtn) clearAnnouncementBtn.disabled = !allowAnnouncements;
        if (announcementsNavItem) {
            announcementsNavItem.textContent = allowAnnouncements
                ? 'التعاميم والقرارات'
                : 'التعاميم والقرارات (غير مشمول)';
        }

        // تحديث حقل ملخص الخواص في إعدادات المنشأة
        const orgEnabledFeaturesInput = document.getElementById('orgEnabledFeatures');
        if (orgEnabledFeaturesInput) {
            orgEnabledFeaturesInput.value = [
                `طلبات الإجازات: ${allowLeaveRequests ? 'مفعلة' : 'غير مشمولة'}`,
                `تصدير تقارير Excel: ${allowExcelExport ? 'مفعل' : 'غير مشمول'}`,
                `التعاميم الإدارية: ${allowAnnouncements ? 'مفعلة' : 'غير مشمولة'}`
            ].join(' · ');
        }
    }

    // عرض رسائل وتنبيهات مالك النظام الموجهة لمدير الـ HR فقط (systemNotice / ownerMessage)
    function applySystemNoticeToUI(orgData) {
        const banner = document.getElementById('systemNoticeBanner');
        const textEl = document.getElementById('systemNoticeText');
        if (!banner || !textEl) return;

        const noticeMsg = (
            orgData?.systemNotice ??
            orgData?.ownerMessage ??
            orgData?.adminNotice ??
            ''
        );
        const cleanMsg = String(noticeMsg || '').trim();

        if (cleanMsg) {
            textEl.textContent = cleanMsg;
            banner.style.display = 'flex';
        } else {
            textEl.textContent = '';
            banner.style.display = 'none';
        }
    }

    // مزامنة إعدادات أوقات الدوام الرسمي وفترة السماح في الواجهة
    function applyWorkScheduleToUI(orgData) {
        if (!orgData) return;
        const scheduleObj = orgData.workSchedule || orgData.attendanceSettings || {};

        const startVal = orgData.workStartTime || scheduleObj.workStartTime || '';
        const endVal = orgData.workEndTime || scheduleObj.workEndTime || '';
        const graceVal = orgData.gracePeriodMinutes ?? scheduleObj.gracePeriodMinutes;

        const startInput = document.getElementById('workStartTime');
        const endInput = document.getElementById('workEndTime');
        const graceInput = document.getElementById('gracePeriodMinutes');

        if (startInput && startVal && document.activeElement !== startInput) {
            startInput.value = String(startVal).trim();
        }
        if (endInput && endVal && document.activeElement !== endInput) {
            endInput.value = String(endVal).trim();
        }
        if (graceInput && graceVal !== undefined && graceVal !== null && document.activeElement !== graceInput) {
            graceInput.value = Number(graceVal);
        }
    }

    // 0. حماية الصفحة وتهيئة البيانات
    let dashboardInitialized = false;
    function initializeDashboard() {
        if (dashboardInitialized) return;
        dashboardInitialized = true;

        const orgCodeInput = document.getElementById('orgCode');
        if (orgCodeInput) {
            orgCodeInput.value = currentOrgCode;
        }

        loadOrganizationDetails();
        loadEmployees();
        loadAttendanceLogs();
        loadLeaveRequests();
        loadSecurityAlerts();
        loadAnnouncements();
    }

    onAuthStateChanged(auth, (user) => {
        const isSessionValid = localStorage.getItem('orgAuthenticated') === 'true' && currentOrgCode;
        if (!user && !isSessionValid) {
            window.location.href = '/index.html';
        } else if (currentOrgCode) {
            initializeDashboard();
        } else {
            window.location.href = '/index.html';
        }
    });

    // 1. جلب وتطبيق بيانات الهوية البصرية والترخيص والخواص للمؤسسة من "Organizations/{orgCode}"
    function applyBrandingToUI(orgData) {
        if (!orgData) return;

        const subObj = orgData.subscription || {};
        const lifetime = isLifetimeLicense(orgData);
        isLifetimeOrg = lifetime;

        const orgName = orgData.name || orgData.orgName || localStorage.getItem('orgName') || '';
        const themeColor = orgData.themeColor || orgData.primaryColor || localStorage.getItem('themeColor') || '#00F0FF';
        const logoData = orgData.logo || orgData.logoUrl || localStorage.getItem('logo') || '';
        const rawPlanName = subObj.planName || orgData.orgType || localStorage.getItem('subscriptionPlan') || localStorage.getItem('orgType') || '';
        const orgType = lifetime
            ? (rawPlanName && !rawPlanName.includes('مدى الحياة') ? `${rawPlanName} · مفعّل مدى الحياة (مملوك بالكامل)` : (rawPlanName || 'ترخيص مدى الحياة (مملوك بالكامل)'))
            : rawPlanName;

        const subscriptionEnd = lifetime
            ? 'مفعّل مدى الحياة (مملوك بالكامل)'
            : (subObj.endDate || orgData.subscriptionEnd || localStorage.getItem('subscriptionEnd') || '');
        const subscriptionStart = subObj.startDate || '';
        const rawMaxEmployees = subObj.maxEmployees !== undefined
            ? Number(subObj.maxEmployees)
            : (orgData.maxEmployees !== undefined ? Number(orgData.maxEmployees) : (Number(localStorage.getItem('maxEmployees')) || 0));

        // في حال الترخيص مدى الحياة يتم إلغاء أي حد أقصى للموظفين
        currentOrgMaxEmployees = lifetime ? 0 : (rawMaxEmployees > 0 ? rawMaxEmployees : 0);

        const isActive = orgData.isActive !== false && orgData.status !== 'suspended' && subObj.status !== 'suspended';

        // تحديث localStorage
        localStorage.setItem('isLifetime', String(lifetime));
        if (orgName) localStorage.setItem('orgName', orgName);
        if (themeColor) {
            localStorage.setItem('themeColor', themeColor);
            localStorage.setItem('primaryColor', themeColor);
            document.documentElement.style.setProperty('--neon-cyan', themeColor);
        }
        if (logoData) {
            localStorage.setItem('logo', logoData);
            localStorage.setItem('logoUrl', logoData);
        }
        if (orgType) {
            localStorage.setItem('orgType', orgType);
            localStorage.setItem('subscriptionPlan', orgType);
        }
        if (subscriptionEnd) localStorage.setItem('subscriptionEnd', subscriptionEnd);
        localStorage.setItem('maxEmployees', String(currentOrgMaxEmployees));

        // تحديث الشريط الجانبي (الشعار بصيغة Base64 Data URL + الاسم + الباقة)
        const sidebarLogo = document.getElementById('sidebarOrgLogo');
        const sidebarTitle = document.getElementById('sidebarOrgTitle');
        const sidebarSubtitle = document.getElementById('sidebarOrgSubtitle');

        if (sidebarLogo) {
            if (logoData) {
                sidebarLogo.src = logoData;
                sidebarLogo.style.display = 'block';
            } else {
                sidebarLogo.style.display = 'none';
            }
        }
        if (sidebarTitle && orgName) {
            sidebarTitle.innerHTML = `<span class="neon-text" style="font-size: 1.4rem;">${orgName}</span>`;
        }
        if (sidebarSubtitle) {
            sidebarSubtitle.textContent = lifetime
                ? 'لوحة الإدارة والمتابعة الميدانية · ترخيص دائم غير محدود'
                : (orgType ? `لوحة الإدارة المعتمدة · ${orgType}` : 'لوحة الإدارة والمتابعة الميدانية');
        }

        // تحديث قسم إعدادات المنشأة
        const orgNameInput = document.getElementById('orgName');
        const orgTypeInput = document.getElementById('orgType');
        const orgSubEndInput = document.getElementById('orgSubscriptionEnd');
        const orgMaxEmpInput = document.getElementById('orgMaxEmployees');
        const orgSavedGeofenceInput = document.getElementById('orgSavedGeofence');
        const settingsLogo = document.getElementById('settingsOrgLogo');
        const settingsSubStatus = document.getElementById('settingsSubStatus');

        if (orgNameInput && orgName) orgNameInput.value = orgName;
        if (orgTypeInput) orgTypeInput.value = orgType || 'باقة المنشآت القياسية';
        if (orgSubEndInput) {
            if (lifetime) {
                orgSubEndInput.value = 'ترخيص دائم غير مقيد بمدة (ملكية كاملة)';
            } else {
                orgSubEndInput.value = subscriptionEnd
                    ? (subscriptionStart ? `${subscriptionStart} إلى ${subscriptionEnd}` : subscriptionEnd)
                    : 'سارٍ وغير محدد بتاريخ انتهاء';
            }
        }
        if (orgMaxEmpInput) {
            if (lifetime) {
                orgMaxEmpInput.value = 'غير محدود (ترخيص دائم معتمد)';
            } else {
                orgMaxEmpInput.value = currentOrgMaxEmployees > 0 ? `${currentOrgMaxEmployees} مستخدم` : 'غير محدود';
            }
        }

        updateEmployeeLimitBadge();

        const gLat = orgData.geofenceLat ?? orgData.lat ?? orgData.latitude;
        const gLng = orgData.geofenceLng ?? orgData.lng ?? orgData.longitude;
        const gRad = orgData.geofenceRadius ?? orgData.radius ?? orgData.radiusMeters;
        if (orgSavedGeofenceInput) {
            if (gLat !== undefined && gLng !== undefined) {
                orgSavedGeofenceInput.value = `خط العرض: ${Number(gLat).toFixed(5)}، خط الطول: ${Number(gLng).toFixed(5)} (نطاق ${gRad || 300} متر)`;
            } else {
                orgSavedGeofenceInput.value = 'لم يتم تحديد موقع المقر والنطاق الجغرافي بعد';
            }
        }

        if (settingsLogo) {
            if (logoData) {
                settingsLogo.src = logoData;
                settingsLogo.style.display = 'block';
            } else {
                settingsLogo.style.display = 'none';
            }
        }
        if (settingsSubStatus) {
            if (!isActive) {
                settingsSubStatus.textContent = 'حالة الحساب: معلق مؤقتاً';
                settingsSubStatus.style.color = 'var(--danger)';
            } else if (lifetime) {
                settingsSubStatus.textContent = 'حالة الترخيص: ترخيص دائم سارٍ (ملكية كاملة)';
                settingsSubStatus.style.color = 'var(--emerald-green)';
            } else {
                settingsSubStatus.textContent = `حالة الاشتراك: سارٍ ونشط ${subscriptionEnd ? `(حتى ${subscriptionEnd})` : ''}`;
                settingsSubStatus.style.color = 'var(--emerald-green)';
            }
        }

        // تحديث مفاتيح الخواص (features) لحظياً
        applyFeatureFlagsToUI(orgData.features);

        // تحديث رسائل وتنبيهات مالك النظام (systemNotice / ownerMessage) لحظياً
        applySystemNoticeToUI(orgData);

        // تحديث أوقات الدوام الرسمي وفترة السماح
        applyWorkScheduleToUI(orgData);

        // تحديث عرض التعميم الحالي إن وجد في وثيقة المؤسسة
        const currentAnnouncementEl = document.getElementById('currentOrgAnnouncement');
        if (currentAnnouncementEl && orgData.announcement !== undefined) {
            if (orgData.announcement) {
                const titlePrefix = orgData.announcementTitle ? `[${orgData.announcementTitle}] — ` : '';
                currentAnnouncementEl.textContent = `${titlePrefix}${orgData.announcement}`;
                currentAnnouncementEl.style.color = 'var(--text-primary)';
            } else {
                currentAnnouncementEl.textContent = 'لا يوجد تعميم نشط حالياً.';
                currentAnnouncementEl.style.color = 'var(--text-secondary)';
            }
        }
    }

    async function loadOrganizationDetails() {
        if (!currentOrgCode) return;

        // تطبيق فوري من localStorage و sessionStorage لمنع وميض الشاشة وتسريع الاستجابة
        const cachedProfile = sessionStorage.getItem(`org_profile_${currentOrgCode}`);
        if (cachedProfile) {
            try {
                const parsed = JSON.parse(cachedProfile);
                applyBrandingToUI(parsed);
            } catch (_) {}
        } else {
            applyBrandingToUI({
                name: localStorage.getItem('orgName'),
                themeColor: localStorage.getItem('themeColor') || localStorage.getItem('primaryColor'),
                logo: localStorage.getItem('logo') || localStorage.getItem('logoUrl'),
                orgType: localStorage.getItem('subscriptionPlan') || localStorage.getItem('orgType'),
                subscriptionEnd: localStorage.getItem('subscriptionEnd'),
                isLifetime: localStorage.getItem('isLifetime') === 'true',
                isActive: localStorage.getItem('isActive') !== 'false'
            });
        }

        try {
            // البحث أولاً في "Organizations" (بحرف O كبير) ثم الاحتياط في "organizations"
            const primaryRef = doc(db, "Organizations", currentOrgCode);
            const fallbackRef = doc(db, "organizations", currentOrgCode);

            const primarySnap = await getDoc(primaryRef);
            if (primarySnap.exists()) {
                const data = primarySnap.data();
                sessionStorage.setItem(`org_profile_${currentOrgCode}`, JSON.stringify(data));
                applyBrandingToUI(data);
            } else {
                const fallbackSnap = await getDoc(fallbackRef);
                if (fallbackSnap.exists()) {
                    const data = fallbackSnap.data();
                    sessionStorage.setItem(`org_profile_${currentOrgCode}`, JSON.stringify(data));
                    applyBrandingToUI(data);
                }
            }

            // استماع لحظي لتحديثات وثيقة المؤسسة في "Organizations/{orgCode}" مع حفظ الـ Unsubscribe
            const unsubOrg = onSnapshot(primaryRef, (snap) => {
                if (snap.exists()) {
                    const data = snap.data();
                    sessionStorage.setItem(`org_profile_${currentOrgCode}`, JSON.stringify(data));
                    applyBrandingToUI(data);
                }
            }, (err) => {
                if (err.name === 'AbortError' || err.code === 'cancelled') return;
            });
            registerUnsub(unsubOrg);
        } catch (error) {
            if (error.name === 'AbortError' || error.code === 'cancelled') return;
            console.error("Error loading organization details:", error);
        }
    }

    // حفظ إعدادات أوقات الدوام الرسمي وفترة السماح في "Organizations/{orgCode}"
    const workScheduleForm = document.getElementById('workScheduleForm');
    if (workScheduleForm) {
        workScheduleForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!currentOrgCode) return;

            const workStartTime = (document.getElementById('workStartTime')?.value || '08:00').trim();
            const workEndTime = (document.getElementById('workEndTime')?.value || '16:00').trim();
            const gracePeriodMinutes = Math.max(0, parseInt(document.getElementById('gracePeriodMinutes')?.value || '15', 10) || 0);

            const saveBtn = document.getElementById('saveWorkScheduleBtn');
            if (saveBtn) {
                saveBtn.disabled = true;
                saveBtn.textContent = 'جاري حفظ إعدادات الدوام...';
            }

            try {
                const schedulePayload = {
                    workStartTime: workStartTime,
                    workEndTime: workEndTime,
                    gracePeriodMinutes: gracePeriodMinutes,
                    workSchedule: {
                        workStartTime: workStartTime,
                        workEndTime: workEndTime,
                        gracePeriodMinutes: gracePeriodMinutes
                    },
                    updatedAt: serverTimestamp()
                };

                await setDoc(doc(db, "Organizations", currentOrgCode), schedulePayload, { merge: true });

                const fallbackRef = doc(db, "organizations", currentOrgCode);
                const fallbackSnap = await getDoc(fallbackRef);
                if (fallbackSnap.exists()) {
                    await setDoc(fallbackRef, schedulePayload, { merge: true });
                }

                showToast(`تم حفظ مواعيد الدوام الرسمي (${workStartTime} - ${workEndTime}) وفترة السماح (${gracePeriodMinutes} دقيقة) بنجاح.`, 'success');
            } catch (err) {
                console.error("Error saving work schedule:", err);
                showToast('تعذر حفظ إعدادات الدوام الرسمي حالياً. يرجى إعادة المحاولة.', 'error');
            } finally {
                if (saveBtn) {
                    saveBtn.disabled = false;
                    saveBtn.textContent = 'حفظ أوقات الدوام الرسمي وفترة السماح';
                }
            }
        });
    }

    // 2. التنقل بين الأقسام وتهيئة الخريطة الواقعية المعتمدة
    const navLinks = document.querySelectorAll('.nav-links li');
    const sections = document.querySelectorAll('.content-section');

    let map = null;
    let marker = null;
    let circle = null;
    let resizeHandle = null;
    let mapLayers = {};
    let activeMapLayer = null;

    function formatDistanceArabic(meters) {
        const val = Math.round(Number(meters) || 0);
        if (val >= 1000 && val % 1000 === 0) {
            return `${val} م (${val / 1000} كم)`;
        }
        return `${val} م`;
    }

    function getPerimeterPoint(lat, lng, radiusMeters) {
        const earthRadius = 6378137;
        const cosLat = Math.max(0.01, Math.cos((lat * Math.PI) / 180));
        const deltaLng = (radiusMeters / (earthRadius * cosLat)) * (180 / Math.PI);
        return L.latLng(lat, lng + deltaLng);
    }

    function syncRadiusControls(radiusVal, skipActiveInput = null) {
        const cleanRadius = Math.max(10, Math.round(Number(radiusVal) || 300));
        const cleanDiameter = cleanRadius * 2;

        const radiusInput = document.getElementById('radius');
        const diameterInput = document.getElementById('diameter');
        const radiusSlider = document.getElementById('radiusSlider');
        const radiusDisplay = document.getElementById('radiusDisplayValue');
        const diameterDisplay = document.getElementById('diameterDisplayValue');

        if (radiusInput && skipActiveInput !== radiusInput) {
            radiusInput.value = cleanRadius;
        }
        if (diameterInput && skipActiveInput !== diameterInput) {
            diameterInput.value = cleanDiameter;
        }
        if (radiusSlider && skipActiveInput !== radiusSlider) {
            if (cleanRadius > Number(radiusSlider.max)) {
                radiusSlider.max = cleanRadius;
            }
            radiusSlider.value = cleanRadius;
        }
        if (radiusDisplay) {
            radiusDisplay.textContent = formatDistanceArabic(cleanRadius);
        }
        if (diameterDisplay) {
            diameterDisplay.textContent = formatDistanceArabic(cleanDiameter);
        }

        const presetBtns = document.querySelectorAll('.geofence-preset-btn');
        presetBtns.forEach((btn) => {
            const btnRad = Number(btn.getAttribute('data-radius'));
            if (btnRad === cleanRadius) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });

        return cleanRadius;
    }

    function updateCoordsSummary(lat, lng, radius) {
        const coordsText = document.getElementById('coordsText');
        const cleanRad = Math.max(10, Math.round(Number(radius) || 300));
        if (coordsText && !isNaN(lat) && !isNaN(lng)) {
            coordsText.textContent = `خط العرض: ${Number(lat).toFixed(6)} · خط الطول: ${Number(lng).toFixed(6)} · البُعد: ${cleanRad} م · القطر: ${cleanRad * 2} م`;
        }
    }

    function updateMarkerAndCircle(lat, lng, radius, options = {}) {
        const cleanRadius = syncRadiusControls(radius, options.skipActiveInput || null);
        const latInput = document.getElementById('lat');
        const lngInput = document.getElementById('lng');

        if (!marker) {
            marker = L.marker([lat, lng], { draggable: true }).addTo(map);
            marker.bindTooltip('مركز المقر المعتمد (اسحب لتغيير الموقع)', { direction: 'top', offset: [0, -10] });
            marker.on('drag', (ev) => {
                const pos = ev.target.getLatLng();
                const currentRad = Math.max(10, Math.round(parseFloat(document.getElementById('radius')?.value) || 300));
                if (circle) circle.setLatLng(pos);
                if (resizeHandle) resizeHandle.setLatLng(getPerimeterPoint(pos.lat, pos.lng, currentRad));
                if (latInput) latInput.value = pos.lat;
                if (lngInput) lngInput.value = pos.lng;
                updateCoordsSummary(pos.lat, pos.lng, currentRad);
            });
        } else if (!options.skipMarkerMove) {
            marker.setLatLng([lat, lng]);
        }

        if (!circle) {
            circle = L.circle([lat, lng], {
                color: '#00F0FF',
                fillColor: '#00F0FF',
                fillOpacity: 0.22,
                weight: 2.5,
                radius: cleanRadius
            }).addTo(map);
        } else {
            circle.setLatLng([lat, lng]);
            circle.setRadius(cleanRadius);
        }

        const edgePoint = getPerimeterPoint(lat, lng, cleanRadius);
        if (!resizeHandle) {
            const handleIcon = L.divIcon({
                className: 'geofence-resize-handle-wrapper',
                html: '<div class="geofence-resize-handle"></div>',
                iconSize: [22, 22],
                iconAnchor: [11, 11]
            });
            resizeHandle = L.marker(edgePoint, {
                draggable: true,
                icon: handleIcon,
                zIndexOffset: 1000
            }).addTo(map);
            resizeHandle.bindTooltip('اسحب لتكبير أو تصغير الدائرة', { direction: 'right', offset: [12, 0] });

            resizeHandle.on('drag', (ev) => {
                if (!marker || !circle) return;
                const center = marker.getLatLng();
                const handlePos = ev.target.getLatLng();
                const newRadius = Math.max(10, Math.round(map.distance(center, handlePos)));
                circle.setRadius(newRadius);
                syncRadiusControls(newRadius);
                updateCoordsSummary(center.lat, center.lng, newRadius);
                ev.target.setTooltipContent(`البُعد: ${newRadius} م · القطر: ${newRadius * 2} م`);
            });

            resizeHandle.on('dragend', (ev) => {
                if (!marker || !circle) return;
                const center = marker.getLatLng();
                const finalRadius = Math.max(10, Math.round(circle.getRadius()));
                ev.target.setTooltipContent('اسحب لتكبير أو تصغير الدائرة');
                syncRadiusControls(finalRadius);
                updateCoordsSummary(center.lat, center.lng, finalRadius);
            });
        } else if (!options.skipHandleMove) {
            resizeHandle.setLatLng(edgePoint);
        }

        if (latInput) latInput.value = lat;
        if (lngInput) lngInput.value = lng;
        updateCoordsSummary(lat, lng, cleanRadius);
    }

    function applyRadiusChange(newRadius, skipActiveInput = null) {
        const cleanRadius = syncRadiusControls(newRadius, skipActiveInput);
        if (marker && map) {
            const pos = marker.getLatLng();
            updateMarkerAndCircle(pos.lat, pos.lng, cleanRadius, { skipActiveInput });
        }
    }

    function switchMapLayer(layerKey) {
        if (!map || !mapLayers[layerKey]) return;
        if (activeMapLayer) {
            map.removeLayer(activeMapLayer);
        }
        activeMapLayer = mapLayers[layerKey];
        activeMapLayer.addTo(map);

        const layerBtns = document.querySelectorAll('.map-layer-btn');
        layerBtns.forEach(btn => {
            if (btn.getAttribute('data-layer') === layerKey) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });
    }

    function initMap() {
        if (map) {
            setTimeout(() => { map.invalidateSize(); }, 100);
            return;
        }

        const mapEl = document.getElementById('map');
        if (!mapEl) return;

        // تهيئة الخريطة الواقعية الحقيقية
        map = L.map('map', {
            zoomControl: true,
            maxZoom: 20
        }).setView([15.3694, 44.1910], 14);

        // 1) الطبقة الواقعية الهجينة
        const hybridLayer = L.tileLayer('https://mt1.google.com/vt/lyrs=y&hl=ar&x={x}&y={y}&z={z}', {
            maxZoom: 20,
            attribution: '&copy; Google Maps Satellite Hybrid'
        });

        // 2) طبقة الشوارع التفصيلية الحقيقية
        const streetsLayer = L.tileLayer('https://mt1.google.com/vt/lyrs=m&hl=ar&x={x}&y={y}&z={z}', {
            maxZoom: 20,
            attribution: '&copy; Google Maps Streets'
        });

        // 3) طبقة القمر الصناعي الصافي عالي الدقة
        const satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 19,
            attribution: '&copy; Esri World Imagery'
        });

        mapLayers = {
            hybrid: hybridLayer,
            streets: streetsLayer,
            satellite: satelliteLayer
        };

        activeMapLayer = hybridLayer;
        activeMapLayer.addTo(map);

        // ربط أزرار تبديل نوع الخريطة
        const layerBtns = document.querySelectorAll('.map-layer-btn');
        layerBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const targetLayer = btn.getAttribute('data-layer');
                switchMapLayer(targetLayer);
            });
        });

        const radiusInput = document.getElementById('radius');
        const diameterInput = document.getElementById('diameter');
        const radiusSlider = document.getElementById('radiusSlider');
        const radiusMinusBtn = document.getElementById('radiusMinusBtn');
        const radiusPlusBtn = document.getElementById('radiusPlusBtn');
        const fitGeofenceBtn = document.getElementById('fitGeofenceBtn');
        const presetBtns = document.querySelectorAll('.geofence-preset-btn');

        map.on('click', function(e) {
            const radius = parseFloat(radiusInput?.value) || 300;
            updateMarkerAndCircle(e.latlng.lat, e.latlng.lng, radius);
        });

        if (radiusInput) {
            radiusInput.addEventListener('input', function() {
                const val = parseFloat(this.value);
                if (!isNaN(val) && val >= 10) {
                    applyRadiusChange(val, this);
                }
            });
        }

        if (diameterInput) {
            diameterInput.addEventListener('input', function() {
                const diamVal = parseFloat(this.value);
                if (!isNaN(diamVal) && diamVal >= 20) {
                    applyRadiusChange(diamVal / 2, this);
                }
            });
        }

        if (radiusSlider) {
            radiusSlider.addEventListener('input', function() {
                const val = parseFloat(this.value);
                if (!isNaN(val)) {
                    applyRadiusChange(val, this);
                }
            });
        }

        if (radiusMinusBtn) {
            radiusMinusBtn.addEventListener('click', () => {
                const current = parseFloat(radiusInput?.value) || 300;
                const next = Math.max(10, current - 25);
                applyRadiusChange(next);
            });
        }

        if (radiusPlusBtn) {
            radiusPlusBtn.addEventListener('click', () => {
                const current = parseFloat(radiusInput?.value) || 300;
                const next = current + 25;
                applyRadiusChange(next);
            });
        }

        presetBtns.forEach((btn) => {
            btn.addEventListener('click', () => {
                const rad = parseFloat(btn.getAttribute('data-radius')) || 300;
                applyRadiusChange(rad);
                if (circle && map) {
                    map.fitBounds(circle.getBounds(), { padding: [40, 40], maxZoom: 18 });
                }
            });
        });

        if (fitGeofenceBtn) {
            fitGeofenceBtn.addEventListener('click', () => {
                if (circle && map) {
                    map.fitBounds(circle.getBounds(), { padding: [40, 40], maxZoom: 18 });
                } else {
                    showToast('يرجى تحديد مركز المقر على الخريطة أولاً.', 'info');
                }
            });
        }

        // البحث عن موقع في الخريطة
        const searchBtn = document.getElementById('mapSearchBtn');
        const searchInput = document.getElementById('mapSearchInput');

        async function performSearch() {
            const qText = searchInput.value.trim();
            if (!qText) return;

            searchBtn.disabled = true;
            searchBtn.textContent = 'جاري البحث...';

            try {
                // 1. فحص إذا كان المُدخل عبارة عن إحداثيات مباشرة (GPS Coordinates مثل 24.7136, 46.6753)
                const coordMatch = qText.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*[,;\s]\s*([+-]?\d+(?:\.\d+)?)\s*$/);
                if (coordMatch) {
                    const lat = parseFloat(coordMatch[1]);
                    const lon = parseFloat(coordMatch[2]);
                    if (!isNaN(lat) && !isNaN(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
                        map.setView([lat, lon], 18);
                        const radius = parseFloat(radiusInput.value) || 300;
                        updateMarkerAndCircle(lat, lon, radius);
                        showToast(`تم الانتقال مباشرة إلى الإحداثيات (${lat.toFixed(5)}, ${lon.toFixed(5)}) بنجاح`, 'success');
                        return;
                    }
                }

                let foundLat = null;
                let foundLon = null;
                let foundLabel = '';

                // 2. استخدام Open-Meteo Geocoding API (سريع جداً ويدعم CORS بالكامل واللغة العربية)
                try {
                    const openMeteoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(qText)}&count=1&language=ar&format=json`;
                    const resp = await fetch(openMeteoUrl);
                    if (resp.ok) {
                        const data = await resp.json();
                        if (data && data.results && data.results.length > 0) {
                            foundLat = parseFloat(data.results[0].latitude);
                            foundLon = parseFloat(data.results[0].longitude);
                            foundLabel = data.results[0].name + (data.results[0].country ? ` (${data.results[0].country})` : '');
                        }
                    }
                } catch (e) {
                    console.warn("Open-Meteo search notice:", e);
                }

                // 3. الاحتياط عبر Nominatim OSM (في حال لم يجد Open-Meteo الموقع)
                if (foundLat === null) {
                    try {
                        const osmUrl = `https://nominatim.openstreetmap.org/search?format=json&accept-language=ar&limit=1&q=${encodeURIComponent(qText)}`;
                        const controller = new AbortController();
                        const timeoutId = setTimeout(() => controller.abort(), 3500);
                        const response = await fetch(osmUrl, { signal: controller.signal });
                        clearTimeout(timeoutId);
                        if (response.ok) {
                            const data = await response.json();
                            if (data && data.length > 0) {
                                foundLat = parseFloat(data[0].lat);
                                foundLon = parseFloat(data[0].lon);
                                foundLabel = data[0].display_name ? data[0].display_name.split(',').slice(0, 2).join(',') : qText;
                            }
                        }
                    } catch (osmErr) {
                        console.warn("Nominatim OSM notice:", osmErr);
                    }
                }

                if (foundLat !== null && foundLon !== null && !isNaN(foundLat) && !isNaN(foundLon)) {
                    map.setView([foundLat, foundLon], 17);
                    const radius = parseFloat(radiusInput.value) || 300;
                    updateMarkerAndCircle(foundLat, foundLon, radius);
                    showToast(`تم الانتقال إلى "${foundLabel || qText}" وتحديده على الخريطة بنجاح`, 'success');
                } else {
                    showToast('لم يتم العثور على الموقع بدقة. يمكنك إدخال الإحداثيات مباشرة (مثل: 24.7136, 46.6753) أو النقر المباشر على الخريطة.', 'info');
                }
            } catch (error) {
                console.warn("Geocoding notice:", error);
                showToast('تعذر البحث عن الموقع عبر الشبكة. يمكنك النقر مباشرة على الخريطة أو لصق الإحداثيات.', 'info');
            } finally {
                searchBtn.disabled = false;
                searchBtn.textContent = 'بحث في الخريطة';
            }
        }

        if (searchBtn) searchBtn.addEventListener('click', performSearch);
        if (searchInput) {
            searchInput.addEventListener('keypress', function(e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    performSearch();
                }
            });
        }

        // زر تحديد موقعي الحالي (GPS)
        const currentLocationBtn = document.getElementById('currentLocationBtn');
        if (currentLocationBtn) {
            currentLocationBtn.addEventListener('click', () => {
                if (!navigator.geolocation) {
                    showToast('عذراً، متصفحك لا يدعم تحديد الموقع الجغرافي.', 'error');
                    return;
                }

                const originalText = currentLocationBtn.textContent;
                currentLocationBtn.textContent = 'جاري التحديد...';
                currentLocationBtn.disabled = true;

                navigator.geolocation.getCurrentPosition(
                    (position) => {
                        const lat = position.coords.latitude;
                        const lon = position.coords.longitude;

                        map.setView([lat, lon], 18);
                        const radius = parseFloat(radiusInput.value) || 300;
                        updateMarkerAndCircle(lat, lon, radius);

                        currentLocationBtn.textContent = originalText;
                        currentLocationBtn.disabled = false;
                        showToast('تم تحديد موقعك الواقعي الحالي بدقة على الخريطة', 'success');
                    },
                    (error) => {
                        console.error('Error getting location:', error);
                        showToast('تعذر الوصول إلى موقعك. يرجى السماح بصلاحية الموقع للمتصفح.', 'error');
                        currentLocationBtn.textContent = originalText;
                        currentLocationBtn.disabled = false;
                    },
                    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
                );
            });
        }

        setTimeout(() => { map.invalidateSize(); }, 100);
    }

    navLinks.forEach(link => {
        link.addEventListener('click', () => {
            navLinks.forEach(l => l.classList.remove('active'));
            sections.forEach(s => s.classList.remove('active'));

            link.classList.add('active');
            const targetId = link.getAttribute('data-target');
            const targetSection = document.getElementById(targetId);
            if (targetSection) targetSection.classList.add('active');

            if (targetId === 'geofences-section') {
                initMap();
                loadGeofenceData();
            }
        });
    });

    // قراءة بيانات النطاق الجغرافي من "Organizations/{orgCode}" (مع احتياط "organizations/{orgCode}")
    async function loadGeofenceData() {
        if (!currentOrgCode) return;
        try {
            let data = null;
            const primarySnap = await getDoc(doc(db, "Organizations", currentOrgCode));
            if (primarySnap.exists()) {
                data = primarySnap.data();
            }

            if (
                !data ||
                (data.geofenceLat === undefined && data.lat === undefined && data.latitude === undefined)
            ) {
                const fallbackSnap = await getDoc(doc(db, "organizations", currentOrgCode));
                if (fallbackSnap.exists()) {
                    data = { ...(fallbackSnap.data() || {}), ...(data || {}) };
                }
            }

            if (data) {
                const locName = data.locationName || data.branchName || data.name || '';
                const savedRadius = data.geofenceRadius ?? data.radius ?? data.radiusMeters ?? 300;
                const savedLat = data.geofenceLat ?? data.lat ?? data.latitude;
                const savedLng = data.geofenceLng ?? data.lng ?? data.longitude;

                const locInput = document.getElementById('locationName');
                const radInput = document.getElementById('radius');

                if (locInput && locName) locInput.value = locName;
                if (radInput && savedRadius) radInput.value = savedRadius;
                syncRadiusControls(savedRadius);

                if (savedLat !== undefined && savedLng !== undefined && map) {
                    const latNum = parseFloat(savedLat);
                    const lngNum = parseFloat(savedLng);
                    const radNum = parseFloat(savedRadius) || 300;
                    if (!isNaN(latNum) && !isNaN(lngNum)) {
                        updateMarkerAndCircle(latNum, lngNum, radNum);
                        if (circle) {
                            map.fitBounds(circle.getBounds(), { padding: [40, 40], maxZoom: 17 });
                        } else {
                            map.setView([latNum, lngNum], 17);
                        }
                    }
                }
            }
        } catch (error) {
            console.error("Error loading geofence data:", error);
        }
    }

    // حفظ إعدادات النطاق الجغرافي (geofenceLat, geofenceLng, geofenceRadius) في "Organizations/{orgCode}"
    const addGeofenceForm = document.getElementById('addGeofenceForm');
    if (addGeofenceForm) {
        addGeofenceForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const locationName = document.getElementById('locationName').value.trim();
            const radius = parseFloat(document.getElementById('radius').value) || 300;
            const lat = parseFloat(document.getElementById('lat').value);
            const lng = parseFloat(document.getElementById('lng').value);

            if (isNaN(lat) || isNaN(lng)) {
                showToast('يرجى النقر على الخريطة أو استخدام البحث لتحديد نقطة مركز المقر أولاً.', 'error');
                return;
            }

            const submitBtn = addGeofenceForm.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'جاري حفظ الإحداثيات...';

            try {
                const geofencePayload = {
                    geofenceLat: lat,
                    geofenceLng: lng,
                    geofenceRadius: radius,
                    lat: lat,
                    lng: lng,
                    latitude: lat,
                    longitude: lng,
                    radius: radius,
                    radiusMeters: radius,
                    locationName: locationName,
                    updatedAt: serverTimestamp()
                };

                // حفظ في "Organizations/{orgCode}" وتحديث "organizations/{orgCode}" إن وجدت
                await setDoc(doc(db, "Organizations", currentOrgCode), geofencePayload, { merge: true });

                const fallbackRef = doc(db, "organizations", currentOrgCode);
                const fallbackSnap = await getDoc(fallbackRef);
                if (fallbackSnap.exists()) {
                    await setDoc(fallbackRef, geofencePayload, { merge: true });
                }

                showToast(`تم حفظ موقع المقر (${locationName}) ونطاق الحضور الجغرافي (${radius} متر) بنجاح.`, 'success');
            } catch (error) {
                console.error("Error saving geofence:", error);
                showToast('تعذر حفظ بيانات النطاق الجغرافي حالياً. يرجى المحاولة لاحقاً.', 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = 'حفظ الموقع والنطاق الجغرافي المعتمد';
            }
        });
    }

    // 3. تسجيل الخروج
    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            cleanupListeners();
            try {
                await signOut(auth);
            } catch (_) {}
            localStorage.removeItem('orgCode');
            localStorage.removeItem('orgAuthenticated');
            sessionStorage.clear();
            window.location.href = '/index.html';
        });
    }

    // 4. إدارة الموظفين ("employees") ونظام الدوام بالساعات وجدول المحاضرات المتغير
    const addEmployeeForm = document.getElementById('addEmployeeForm');
    const employeesTableBody = document.querySelector('#employeesTable tbody');
    const totalEmpStat = document.getElementById('totalEmpCount');

    // ========================================================
    // نظام الدوام بالساعات وجدول المحاضرات الأسبوعي المتغير (Hourly & Lectures Schedule)
    // متوافق 100% مع تطبيق الأندرويد الميداني وقاعدة بيانات Firestore
    // ========================================================
    const WEEK_DAYS = [
        { key: 'Saturday', dayKey: 'SATURDAY', nameAr: 'السبت', nameEn: 'Saturday' },
        { key: 'Sunday', dayKey: 'SUNDAY', nameAr: 'الأحد', nameEn: 'Sunday' },
        { key: 'Monday', dayKey: 'MONDAY', nameAr: 'الإثنين', nameEn: 'Monday' },
        { key: 'Tuesday', dayKey: 'TUESDAY', nameAr: 'الثلاثاء', nameEn: 'Tuesday' },
        { key: 'Wednesday', dayKey: 'WEDNESDAY', nameAr: 'الأربعاء', nameEn: 'Wednesday' },
        { key: 'Thursday', dayKey: 'THURSDAY', nameAr: 'الخميس', nameEn: 'Thursday' },
        { key: 'Friday', dayKey: 'FRIDAY', nameAr: 'الجمعة', nameEn: 'Friday' }
    ];

    function calculateHours(start, end) {
        if (!start || !end) return 0;
        const [sH, sM] = start.split(':').map(Number);
        const [eH, eM] = end.split(':').map(Number);
        if (isNaN(sH) || isNaN(sM) || isNaN(eH) || isNaN(eM)) return 0;
        const startTotal = sH * 60 + sM;
        const endTotal = eH * 60 + eM;
        if (endTotal <= startTotal) return 0;
        const diff = (endTotal - startTotal) / 60;
        return Math.round(diff * 10) / 10;
    }

    function createDefaultSchedule() {
        return {
            Saturday: { hasWork: true, start: "08:00", end: "12:00", targetHours: 4 },
            Sunday: { hasWork: false, start: "", end: "", targetHours: 0 },
            Monday: { hasWork: true, start: "08:00", end: "12:00", targetHours: 4 },
            Tuesday: { hasWork: false, start: "", end: "", targetHours: 0 },
            Wednesday: { hasWork: true, start: "08:00", end: "12:00", targetHours: 4 },
            Thursday: { hasWork: false, start: "", end: "", targetHours: 0 },
            Friday: { hasWork: false, start: "", end: "", targetHours: 0 }
        };
    }

    // توحيد قراءة الجدول الأسبوعي سواء كان مصفوفة Array (من الأندرويد) أو كائن Map
    function normalizeScheduleInput(scheduleRaw) {
        const map = {};
        if (Array.isArray(scheduleRaw)) {
            scheduleRaw.forEach((item) => {
                if (!item) return;
                const k = (item.dayKey || item.dayNameEn || item.key || '').toUpperCase();
                const matchedDay = WEEK_DAYS.find(d => d.dayKey === k || d.key.toUpperCase() === k || d.nameEn.toUpperCase() === k);
                const standardKey = matchedDay ? matchedDay.key : (item.key || item.dayKey || item.dayNameEn);
                const hasWork = item.isWorkday !== undefined ? !!item.isWorkday : !!item.hasWork;
                const start = item.startTime || item.start || '';
                const end = item.endTime || item.end || '';
                const targetHours = item.hoursCount !== undefined ? Number(item.hoursCount) : (item.targetHours || 0);
                map[standardKey] = { hasWork, start, end, targetHours };
            });
        } else if (scheduleRaw && typeof scheduleRaw === 'object') {
            Object.entries(scheduleRaw).forEach(([key, val]) => {
                if (!val || typeof val !== 'object') return;
                const matchedDay = WEEK_DAYS.find(d => d.key.toLowerCase() === key.toLowerCase() || d.dayKey.toLowerCase() === key.toLowerCase());
                const standardKey = matchedDay ? matchedDay.key : key;
                const hasWork = val.isWorkday !== undefined ? !!val.isWorkday : !!val.hasWork;
                const start = val.startTime || val.start || '';
                const end = val.endTime || val.end || '';
                const targetHours = val.hoursCount !== undefined ? Number(val.hoursCount) : (val.targetHours || 0);
                map[standardKey] = { hasWork, start, end, targetHours };
            });
        }
        return map;
    }

    function renderScheduleTable(prefix, scheduleData) {
        const tbody = document.getElementById(`${prefix}ScheduleTableBody`);
        if (!tbody) return;

        let currentSchedule = scheduleData;
        if (!currentSchedule) {
            currentSchedule = createDefaultSchedule();
        } else if (Array.isArray(currentSchedule)) {
            currentSchedule = normalizeScheduleInput(currentSchedule);
        }

        tbody.innerHTML = '';

        WEEK_DAYS.forEach((day) => {
            const dayKey = day.key;
            const data = currentSchedule[dayKey] || { hasWork: false, start: "", end: "", targetHours: 0 };
            const hasWork = !!data.hasWork;
            const startVal = data.start || (hasWork ? "08:00" : "");
            const endVal = data.end || (hasWork ? "12:00" : "");
            const targetHours = hasWork ? calculateHours(startVal, endVal) : 0;

            const tr = document.createElement('tr');
            tr.className = hasWork ? 'day-active' : 'day-disabled';
            tr.id = `${prefix}-row-${dayKey}`;

            tr.innerHTML = `
                <td>
                    <div class="day-name-cell">
                        <span>${day.nameAr}</span>
                        <span class="day-badge">${dayKey}</span>
                    </div>
                </td>
                <td>
                    <label class="day-toggle-switch">
                        <input type="checkbox" class="${prefix}-day-toggle" data-day="${dayKey}" ${hasWork ? 'checked' : ''}>
                        <span class="day-toggle-label" id="${prefix}-toggle-label-${dayKey}">${hasWork ? 'مفعل' : 'عطلة'}</span>
                    </label>
                </td>
                <td>
                    <input type="time" class="schedule-time-input ${prefix}-day-start" data-day="${dayKey}" value="${startVal}" ${!hasWork ? 'disabled' : ''}>
                </td>
                <td>
                    <input type="time" class="schedule-time-input ${prefix}-day-end" data-day="${dayKey}" value="${endVal}" ${!hasWork ? 'disabled' : ''}>
                </td>
                <td>
                    <span class="day-hours-badge ${targetHours > 0 ? '' : 'zero'}" id="${prefix}-hours-${dayKey}">${targetHours} ساعة</span>
                </td>
            `;

            tbody.appendChild(tr);
        });

        updateScheduleTotal(prefix);
    }

    function updateDayRow(prefix, dayKey) {
        const tr = document.getElementById(`${prefix}-row-${dayKey}`);
        if (!tr) return;
        const toggle = tr.querySelector(`.${prefix}-day-toggle`);
        const startInput = tr.querySelector(`.${prefix}-day-start`);
        const endInput = tr.querySelector(`.${prefix}-day-end`);
        const label = document.getElementById(`${prefix}-toggle-label-${dayKey}`);
        const badge = document.getElementById(`${prefix}-hours-${dayKey}`);

        const isChecked = toggle ? toggle.checked : false;

        if (isChecked) {
            tr.className = 'day-active';
            if (label) label.textContent = 'مفعل';
            if (startInput) {
                startInput.disabled = false;
                if (!startInput.value) startInput.value = '08:00';
            }
            if (endInput) {
                endInput.disabled = false;
                if (!endInput.value) endInput.value = '12:00';
            }
            const hours = calculateHours(startInput?.value, endInput?.value);
            if (badge) {
                badge.textContent = `${hours} ساعة`;
                badge.className = `day-hours-badge ${hours > 0 ? '' : 'zero'}`;
            }
        } else {
            tr.className = 'day-disabled';
            if (label) label.textContent = 'عطلة';
            if (startInput) startInput.disabled = true;
            if (endInput) endInput.disabled = true;
            if (badge) {
                badge.textContent = `0 ساعة`;
                badge.className = 'day-hours-badge zero';
            }
        }
        updateScheduleTotal(prefix);
    }

    function updateScheduleTotal(prefix) {
        const tbody = document.getElementById(`${prefix}ScheduleTableBody`);
        const totalBadge = document.getElementById(`${prefix}TotalWeeklyHoursBadge`);
        if (!tbody || !totalBadge) return;

        let totalHours = 0;
        WEEK_DAYS.forEach((day) => {
            const tr = document.getElementById(`${prefix}-row-${day.key}`);
            if (tr) {
                const toggle = tr.querySelector(`.${prefix}-day-toggle`);
                const startInput = tr.querySelector(`.${prefix}-day-start`);
                const endInput = tr.querySelector(`.${prefix}-day-end`);
                if (toggle && toggle.checked) {
                    totalHours += calculateHours(startInput?.value, endInput?.value);
                }
            }
        });
        totalHours = Math.round(totalHours * 10) / 10;
        totalBadge.textContent = totalHours;
    }

    function getSchedulePayloadFromUI(prefix) {
        const scheduleArray = [];
        const scheduleMap = {};
        let totalHours = 0;

        WEEK_DAYS.forEach((day) => {
            const dayKey = day.key;
            const tr = document.getElementById(`${prefix}-row-${dayKey}`);
            let hasWork = false;
            let start = '';
            let end = '';
            let targetHours = 0;

            if (tr) {
                const toggle = tr.querySelector(`.${prefix}-day-toggle`);
                const startInput = tr.querySelector(`.${prefix}-day-start`);
                const endInput = tr.querySelector(`.${prefix}-day-end`);
                hasWork = toggle ? toggle.checked : false;
                start = hasWork ? (startInput?.value || '') : '';
                end = hasWork ? (endInput?.value || '') : '';
                targetHours = hasWork ? calculateHours(start, end) : 0;
            }

            if (hasWork) {
                totalHours += targetHours;
            }

            scheduleMap[dayKey] = {
                hasWork: hasWork,
                start: start,
                end: end,
                targetHours: targetHours
            };

            scheduleArray.push({
                dayKey: day.dayKey,
                dayNameAr: day.nameAr,
                dayNameEn: day.nameEn,
                isWorkday: hasWork,
                startTime: start,
                endTime: end,
                hoursCount: targetHours
            });
        });

        totalHours = Math.round(totalHours * 10) / 10;
        const workSystemStr = `نظام الساعات ( ${totalHours} س / أسبوعياً )`;

        return {
            weeklySchedule: scheduleArray, // Array مخصص 100% لتطبيق الأندرويد الميداني
            weeklyScheduleMap: scheduleMap, // Map للتوافق الخلفي
            totalWeeklyHours: totalHours,
            targetWeeklyHours: totalHours,
            workSystem: workSystemStr
        };
    }

    function setupScheduleEventListeners(prefix) {
        const tbody = document.getElementById(`${prefix}ScheduleTableBody`);
        if (!tbody) return;

        tbody.addEventListener('change', (e) => {
            const target = e.target;
            const dayKey = target.getAttribute('data-day');
            if (dayKey) {
                if (target.classList.contains(`${prefix}-day-toggle`)) {
                    updateDayRow(prefix, dayKey);
                } else if (target.classList.contains(`${prefix}-day-start`) || target.classList.contains(`${prefix}-day-end`)) {
                    const tr = document.getElementById(`${prefix}-row-${dayKey}`);
                    const startInput = tr?.querySelector(`.${prefix}-day-start`);
                    const endInput = tr?.querySelector(`.${prefix}-day-end`);
                    const badge = document.getElementById(`${prefix}-hours-${dayKey}`);
                    const hours = calculateHours(startInput?.value, endInput?.value);
                    if (badge) {
                        badge.textContent = `${hours} ساعة`;
                        badge.className = `day-hours-badge ${hours > 0 ? '' : 'zero'}`;
                    }
                    updateScheduleTotal(prefix);
                }
            }
        });

        tbody.addEventListener('input', (e) => {
            const target = e.target;
            const dayKey = target.getAttribute('data-day');
            if (dayKey && (target.classList.contains(`${prefix}-day-start`) || target.classList.contains(`${prefix}-day-end`))) {
                const tr = document.getElementById(`${prefix}-row-${dayKey}`);
                const startInput = tr?.querySelector(`.${prefix}-day-start`);
                const endInput = tr?.querySelector(`.${prefix}-day-end`);
                const badge = document.getElementById(`${prefix}-hours-${dayKey}`);
                const hours = calculateHours(startInput?.value, endInput?.value);
                if (badge) {
                    badge.textContent = `${hours} ساعة`;
                    badge.className = `day-hours-badge ${hours > 0 ? '' : 'zero'}`;
                }
                updateScheduleTotal(prefix);
            }
        });

        // أزرار الضبط السريع للجدول
        const presetBtn = document.getElementById(`${prefix}PresetLecturesBtn`);
        if (presetBtn) {
            presetBtn.addEventListener('click', () => {
                const preset = {
                    Saturday: { hasWork: true, start: "08:00", end: "12:00", targetHours: 4 },
                    Sunday: { hasWork: false, start: "", end: "", targetHours: 0 },
                    Monday: { hasWork: true, start: "08:00", end: "12:00", targetHours: 4 },
                    Tuesday: { hasWork: false, start: "", end: "", targetHours: 0 },
                    Wednesday: { hasWork: true, start: "08:00", end: "12:00", targetHours: 4 },
                    Thursday: { hasWork: false, start: "", end: "", targetHours: 0 },
                    Friday: { hasWork: false, start: "", end: "", targetHours: 0 }
                };
                renderScheduleTable(prefix, preset);
                showToast('تم تطبيق الجدول الأكاديمي النموذجي (سبت - إثنين - أربعاء) بنجاح.', 'info');
            });
        }

        const allBtn = document.getElementById(`${prefix}AllDaysBtn`);
        if (allBtn) {
            allBtn.addEventListener('click', () => {
                const all = {};
                WEEK_DAYS.forEach((d) => {
                    all[d.key] = { hasWork: true, start: "08:00", end: "14:00", targetHours: 6 };
                });
                renderScheduleTable(prefix, all);
            });
        }

        const clearBtn = document.getElementById(`${prefix}ClearAllDaysBtn`);
        if (clearBtn) {
            clearBtn.addEventListener('click', () => {
                const cleared = {};
                WEEK_DAYS.forEach((d) => {
                    cleared[d.key] = { hasWork: false, start: "", end: "", targetHours: 0 };
                });
                renderScheduleTable(prefix, cleared);
            });
        }
    }

    // إعداد واجهة نوع نظام العمل واستمارة الإضافة
    const addScheduleContainer = document.getElementById('addScheduleContainer');
    const addWorkTypeRadios = document.querySelectorAll('input[name="addWorkType"]');
    const addWorkTypeFixedCard = document.getElementById('addWorkTypeFixedCard');
    const addWorkTypeHourlyCard = document.getElementById('addWorkTypeHourlyCard');

    addWorkTypeRadios.forEach((radio) => {
        radio.addEventListener('change', () => {
            if (radio.value === 'hourly') {
                if (addScheduleContainer) addScheduleContainer.style.display = 'block';
                if (addWorkTypeHourlyCard) addWorkTypeHourlyCard.classList.add('active');
                if (addWorkTypeFixedCard) addWorkTypeFixedCard.classList.remove('active');
            } else {
                if (addScheduleContainer) addScheduleContainer.style.display = 'none';
                if (addWorkTypeFixedCard) addWorkTypeFixedCard.classList.add('active');
                if (addWorkTypeHourlyCard) addWorkTypeHourlyCard.classList.remove('active');
            }
        });
    });

    // تهيئة جدول الإضافة
    renderScheduleTable('add', createDefaultSchedule());
    setupScheduleEventListeners('add');

    // إعداد واجهة نافذة التعديل (Edit Employee Modal)
    const editEmployeeModal = document.getElementById('editEmployeeModal');
    const editEmployeeForm = document.getElementById('editEmployeeForm');
    const closeEditModalBtn = document.getElementById('closeEditModalBtn');
    const cancelEditModalBtn = document.getElementById('cancelEditModalBtn');
    const editScheduleContainer = document.getElementById('editScheduleContainer');
    const editWorkTypeRadios = document.querySelectorAll('input[name="editWorkType"]');
    const editWorkTypeFixedCard = document.getElementById('editWorkTypeFixedCard');
    const editWorkTypeHourlyCard = document.getElementById('editWorkTypeHourlyCard');

    editWorkTypeRadios.forEach((radio) => {
        radio.addEventListener('change', () => {
            if (radio.value === 'hourly') {
                if (editScheduleContainer) editScheduleContainer.style.display = 'block';
                if (editWorkTypeHourlyCard) editWorkTypeHourlyCard.classList.add('active');
                if (editWorkTypeFixedCard) editWorkTypeFixedCard.classList.remove('active');
            } else {
                if (editScheduleContainer) editScheduleContainer.style.display = 'none';
                if (editWorkTypeFixedCard) editWorkTypeFixedCard.classList.add('active');
                if (editWorkTypeHourlyCard) editWorkTypeHourlyCard.classList.remove('active');
            }
        });
    });

    setupScheduleEventListeners('edit');

    function closeEditModal() {
        if (editEmployeeModal) {
            editEmployeeModal.style.display = 'none';
        }
    }

    if (closeEditModalBtn) closeEditModalBtn.addEventListener('click', closeEditModal);
    if (cancelEditModalBtn) cancelEditModalBtn.addEventListener('click', closeEditModal);
    if (editEmployeeModal) {
        editEmployeeModal.addEventListener('click', (e) => {
            if (e.target === editEmployeeModal) closeEditModal();
        });
    }

    function openEditModal(emp, docId, empCode) {
        if (!editEmployeeModal) return;

        document.getElementById('editEmpDocId').value = docId;
        document.getElementById('editEmpCode').value = empCode;
        document.getElementById('editEmpDisplayCode').value = empCode;
        document.getElementById('editEmpName').value = emp.name || '';
        document.getElementById('editEmpDepartment').value = emp.department || '';
        document.getElementById('editEmpJobTitle').value = emp.jobTitle || emp.role || emp.position || '';

        const titleEl = document.getElementById('editModalTitle');
        if (titleEl) titleEl.textContent = `جدول نصاب الساعات والأيام المعتمدة: ${emp.name || empCode}`;

        const isHourly = emp.workType === 'hourly' || (emp.workSystem && emp.workSystem.includes('الساعات')) || (emp.totalWeeklyHours > 0 && emp.totalWeeklyHours !== 40);
        const fixedRadio = document.querySelector('input[name="editWorkType"][value="fixed"]');
        const hourlyRadio = document.querySelector('input[name="editWorkType"][value="hourly"]');

        if (isHourly) {
            if (hourlyRadio) hourlyRadio.checked = true;
            if (editWorkTypeHourlyCard) editWorkTypeHourlyCard.classList.add('active');
            if (editWorkTypeFixedCard) editWorkTypeFixedCard.classList.remove('active');
            if (editScheduleContainer) editScheduleContainer.style.display = 'block';
        } else {
            if (fixedRadio) fixedRadio.checked = true;
            if (editWorkTypeFixedCard) editWorkTypeFixedCard.classList.add('active');
            if (editWorkTypeHourlyCard) editWorkTypeHourlyCard.classList.remove('active');
            if (editScheduleContainer) editScheduleContainer.style.display = 'none';
        }

        const rawSchedule = emp.weeklySchedule || emp.weeklyScheduleMap;
        const normalized = normalizeScheduleInput(rawSchedule || createDefaultSchedule());
        renderScheduleTable('edit', normalized);
        editEmployeeModal.style.display = 'flex';
    }

    // حفظ تعديلات الموظف والجدول في Firestore بالتزامن المزدوج المباشر
    if (editEmployeeForm) {
        editEmployeeForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const docId = document.getElementById('editEmpDocId').value;
            const empCode = document.getElementById('editEmpCode').value;
            const name = document.getElementById('editEmpName').value.trim();
            const department = document.getElementById('editEmpDepartment').value.trim();
            const jobTitle = document.getElementById('editEmpJobTitle').value.trim();
            const workType = document.querySelector('input[name="editWorkType"]:checked')?.value || 'fixed';

            const saveBtn = document.getElementById('saveEditEmployeeBtn');
            if (saveBtn) {
                saveBtn.disabled = true;
                saveBtn.textContent = 'جاري مزامنة وحفظ التعديلات...';
            }

            try {
                const updatePayload = {
                    name: name,
                    department: department,
                    jobTitle: jobTitle,
                    role: jobTitle,
                    workType: workType,
                    updatedAt: serverTimestamp()
                };

                if (workType === 'hourly') {
                    const scheduleData = getSchedulePayloadFromUI('edit');
                    updatePayload.workSystem = scheduleData.workSystem;
                    updatePayload.totalWeeklyHours = scheduleData.totalWeeklyHours;
                    updatePayload.targetWeeklyHours = scheduleData.targetWeeklyHours;
                    updatePayload.weeklySchedule = scheduleData.weeklySchedule; // Array 100% للأندرويد
                    updatePayload.weeklyScheduleMap = scheduleData.weeklyScheduleMap;
                } else {
                    updatePayload.workType = 'fixed';
                    updatePayload.workSystem = "دوام كامل 8 ساعات";
                    updatePayload.totalWeeklyHours = 40;
                    updatePayload.targetWeeklyHours = 40;
                }

                // 1. التحديث في مجموعة employees الجذرية
                const empRef = doc(db, "employees", docId);
                await updateDoc(empRef, updatePayload);

                if (empCode && empCode !== docId) {
                    const codeRef = doc(db, "employees", empCode);
                    const codeSnap = await getDoc(codeRef);
                    if (codeSnap.exists()) {
                        await updateDoc(codeRef, updatePayload);
                    }
                }

                // 2. التحديث في مسار /organizations/{orgId}/employees/{employeeId}
                if (currentOrgCode) {
                    try {
                        const orgEmpRef = doc(db, "organizations", currentOrgCode, "employees", empCode);
                        await setDoc(orgEmpRef, updatePayload, { merge: true });
                    } catch (e1) {
                        console.warn("Could not write to organizations/employees:", e1);
                    }
                    try {
                        const orgEmpCapRef = doc(db, "Organizations", currentOrgCode, "employees", empCode);
                        await setDoc(orgEmpCapRef, updatePayload, { merge: true });
                    } catch (e2) {
                        console.warn("Could not write to Organizations/employees:", e2);
                    }
                }

                showToast(`تم حفظ وتحديث بيانات وجدول الموظف (${name}) ومزامنته لحظياً مع التطبيق.`, 'success');
                closeEditModal();
            } catch (err) {
                console.error("Error updating employee schedule:", err);
                showToast('تعذر حفظ التعديلات حالياً: ' + err.message, 'error');
            } finally {
                if (saveBtn) {
                    saveBtn.disabled = false;
                    saveBtn.textContent = 'حفظ التعديلات وجدول الدوام';
                }
            }
        });
    }

    function renderEmployeesTable(filterText = '') {
        if (!employeesTableBody) return;
        const cleanQuery = (filterText || '').trim().toLowerCase();
        const searchCountEl = document.getElementById('employeeSearchCount');

        let filtered = allEmployeesList;
        if (cleanQuery) {
            filtered = allEmployeesList.filter(item => {
                const emp = item.data;
                const empCode = String(item.code || '').toLowerCase();
                const name = String(emp.name || '').toLowerCase();
                const dept = String(emp.department || '').toLowerCase();
                const title = String(emp.jobTitle || emp.role || '').toLowerCase();
                const workSystem = String(emp.workSystem || '').toLowerCase();
                const workType = emp.workType === 'hourly' ? 'ساعات' : 'دوام كامل 8 ساعات';
                return (
                    empCode.includes(cleanQuery) ||
                    name.includes(cleanQuery) ||
                    dept.includes(cleanQuery) ||
                    title.includes(cleanQuery) ||
                    workSystem.includes(cleanQuery) ||
                    workType.includes(cleanQuery)
                );
            });
        }

        if (searchCountEl) {
            if (cleanQuery) {
                searchCountEl.textContent = `(المطابق: ${filtered.length} من إجمالي ${allEmployeesList.length})`;
            } else {
                searchCountEl.textContent = allEmployeesList.length > 0 ? `(الإجمالي: ${allEmployeesList.length} كادر)` : '';
            }
        }

        employeesTableBody.innerHTML = '';

        if (filtered.length === 0) {
            const emptyMsg = cleanQuery
                ? `لا توجد نتائج مطابقة لبحثك: "${filterText}"`
                : 'لا توجد بيانات موظفين مسجلة في المنشأة حتى الآن.';
            employeesTableBody.innerHTML = `<tr><td colspan="7" class="empty-state-cell">${emptyMsg}</td></tr>`;
            return;
        }

        const fragment = document.createDocumentFragment();

        filtered.forEach(item => {
            const emp = item.data;
            const docId = item.id;
            const empCode = item.code;

            const tr = document.createElement('tr');
            const deptAndTitle = [emp.department, emp.jobTitle || emp.role || emp.position].filter(Boolean).join(' • ') || '-';
            const isEmpActive = emp.isActive !== false && emp.status !== 'suspended' && emp.status !== 'موقوف';
            const statusText = isEmpActive ? 'نشط' : 'موقوف';

            let workTypeHtml = '';
            const isHourly = emp.workType === 'hourly' || (emp.workSystem && emp.workSystem.includes('الساعات')) || (emp.totalWeeklyHours > 0 && emp.totalWeeklyHours !== 40);
            if (isHourly) {
                const hours = emp.totalWeeklyHours ?? emp.targetWeeklyHours ?? 0;
                workTypeHtml = `<span class="badge-work-hourly">⏱️ نظام الساعات ( <strong>${hours} س / أسبوعياً</strong> )</span>`;
            } else {
                workTypeHtml = `<span class="badge-work-fixed">🏢 دوام كامل 8 ساعات</span>`;
            }

            const boundDevice = emp.boundDeviceId || emp.deviceId || emp.deviceFingerprint || '';
            const deviceModelStr = (emp.deviceModel || emp.deviceName) ? ` (${emp.deviceModel || emp.deviceName})` : '';
            const deviceStatusHtml = boundDevice
                ? `<span style="color: var(--emerald-green); font-size: 0.85rem; font-family: monospace;">${boundDevice}${deviceModelStr}</span>`
                : `<span style="color: var(--text-secondary);">غير مقترن (بانتظار الربط)</span>`;

            const actionsHtml = `
                <div class="emp-actions-group">
                    <button type="button" class="btn-edit-emp btn-sm" data-docid="${docId}" data-code="${empCode}">📅 الجدول ونظام العمل</button>
                    <button type="button" class="btn-danger btn-sm reset-device-btn" data-docid="${docId}" data-code="${empCode}">إلغاء اقتران الجهاز</button>
                </div>
            `;

            tr.innerHTML = `
                <td style="font-family: monospace; font-weight: 600;">${empCode}</td>
                <td style="font-weight: 600; color: #fff;">${emp.name || '-'}</td>
                <td>${deptAndTitle}</td>
                <td>${workTypeHtml}</td>
                <td style="color: ${isEmpActive ? 'var(--emerald-green)' : 'var(--danger)'}; font-weight: 600;">${statusText}</td>
                <td>${deviceStatusHtml}</td>
                <td>${actionsHtml}</td>
            `;
            fragment.appendChild(tr);
        });

        employeesTableBody.appendChild(fragment);
    }

    function loadEmployees() {
        if (!currentOrgCode) return;
        const rootQuery = query(collection(db, "employees"), where("orgCode", "==", currentOrgCode));
        const orgSubQuery = collection(db, "organizations", currentOrgCode, "employees");

        let rootList = [];
        let orgSubList = [];

        function combineAndRender() {
            employeesCache.clear();
            const mergedMap = new Map();

            rootList.forEach(item => {
                mergedMap.set(item.code, item);
            });

            orgSubList.forEach(item => {
                if (mergedMap.has(item.code)) {
                    const existing = mergedMap.get(item.code);
                    mergedMap.set(item.code, {
                        id: item.id || existing.id,
                        code: item.code,
                        data: { ...existing.data, ...item.data }
                    });
                } else {
                    mergedMap.set(item.code, item);
                }
            });

            allEmployeesList = Array.from(mergedMap.values());
            allEmployeesList.forEach(item => {
                employeesCache.set(item.code, item.data);
            });

            const currentSearch = document.getElementById('employeeSearchInput')?.value || '';
            renderEmployeesTable(currentSearch);

            if (totalEmpStat) {
                totalEmpStat.textContent = allEmployeesList.length;
            }
            updateEmployeeLimitBadge();
        }

        const unsubEmployees = onSnapshot(rootQuery, (snapshot) => {
            rootList = [];
            snapshot.forEach((docSnap) => {
                const emp = docSnap.data();
                const docId = docSnap.id;
                const empCode = emp.employeeId || emp.employeeCode || docId;
                rootList.push({ id: docId, code: empCode, data: emp });
            });
            combineAndRender();
        }, (error) => {
            if (error.name === 'AbortError' || error.code === 'cancelled') return;
            console.error("Error loading employees from root collection:", error);
        });
        registerUnsub(unsubEmployees);

        try {
            const unsubOrgEmployees = onSnapshot(orgSubQuery, (snapshot) => {
                orgSubList = [];
                snapshot.forEach((docSnap) => {
                    const emp = docSnap.data();
                    const docId = docSnap.id;
                    const empCode = emp.employeeId || emp.employeeCode || docId;
                    orgSubList.push({ id: docId, code: empCode, data: emp });
                });
                combineAndRender();
            }, (_) => {
                // Ignore if subcollection does not exist or has security restrictions
            });
            registerUnsub(unsubOrgEmployees);
        } catch (_) {}

        // ربط حقل البحث الفوري السريع للموظفين بـ Debounce لتفادي الـ Lag
        const empSearchInput = document.getElementById('employeeSearchInput');
        if (empSearchInput && !empSearchInput._hasBoundEvent) {
            empSearchInput._hasBoundEvent = true;
            empSearchInput.addEventListener('input', debounce((e) => {
                renderEmployeesTable(e.target.value);
            }, 120));
        }

        // أحداث أزرار الجدول: تعديل الموظف والجدول + إلغاء اقتران الجهاز
        if (employeesTableBody) {
            employeesTableBody.addEventListener('click', async (e) => {
                // زر تعديل بيانات وجدول الموظف
                const editBtn = e.target.closest('.btn-edit-emp');
                if (editBtn) {
                    const empCode = editBtn.getAttribute('data-code');
                    const docId = editBtn.getAttribute('data-docid');
                    const emp = employeesCache.get(empCode) || {};
                    openEditModal(emp, docId, empCode);
                    return;
                }

                // زر إلغاء اقتران الجهاز
                const resetBtn = e.target.closest('.reset-device-btn');
                if (resetBtn) {
                    const docId = resetBtn.getAttribute('data-docid');
                    const empCode = resetBtn.getAttribute('data-code');

                    resetBtn.disabled = true;
                    resetBtn.textContent = 'جاري المعالجة...';

                    try {
                        const resetPayload = {
                            boundDeviceId: null,
                            deviceId: "",
                            deviceFingerprint: "",
                            deviceModel: "",
                            deviceName: "",
                            updatedAt: serverTimestamp()
                        };

                        const empRef = doc(db, "employees", docId);
                        await updateDoc(empRef, resetPayload);

                        if (empCode && empCode !== docId) {
                            const codeRef = doc(db, "employees", empCode);
                            const codeSnap = await getDoc(codeRef);
                            if (codeSnap.exists()) {
                                await updateDoc(codeRef, resetPayload);
                            }
                        }

                        // التحديث أيضاً في مسار /organizations/{orgId}/employees/{empCode}
                        if (currentOrgCode) {
                            try {
                                const orgEmpRef = doc(db, "organizations", currentOrgCode, "employees", empCode);
                                await setDoc(orgEmpRef, resetPayload, { merge: true });
                            } catch (_) {}
                            try {
                                const orgEmpCapRef = doc(db, "Organizations", currentOrgCode, "employees", empCode);
                                await setDoc(orgEmpCapRef, resetPayload, { merge: true });
                            } catch (_) {}
                        }

                        showToast(`تم فك اقتران الجهاز للموظف (${empCode}) بنجاح. يستطيع الآن تسجيل الدخول وربط جهازه الجديد.`, 'success');
                    } catch (error) {
                        console.error("Error resetting device:", error);
                        showToast('تعذر فك اقتران الجهاز حالياً. يرجى المحاولة لاحقاً.', 'error');
                    } finally {
                        resetBtn.disabled = false;
                        resetBtn.textContent = 'إلغاء اقتران الجهاز';
                    }
                }
            });
        }
    }

    // إضافة موظف جديد في مجموعة "employees" بالحقول المتوافقة 100% مع تطبيق الأندرويد والجدول الأسبوعي
    if (addEmployeeForm) {
        addEmployeeForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            if (!isLifetimeOrg && currentOrgMaxEmployees > 0 && employeesCache.size >= currentOrgMaxEmployees) {
                showToast(`تم الوصول للحد الأقصى لعدد المستخدمين المصرح بهم في الباقة (${currentOrgMaxEmployees} مستخدم). يُرجى ترقية الخطة لإضافة كوادر جديدة.`, 'error');
                return;
            }

            const submitBtn = addEmployeeForm.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'جاري الاعتماد والتسجيل...';

            const name = document.getElementById('empName').value.trim();
            const empCode = document.getElementById('empCode').value.trim().toUpperCase();
            const department = (document.getElementById('empDepartment')?.value || '').trim() || 'الإدارة العامة';
            const jobTitle = (document.getElementById('empJobTitle')?.value || '').trim() || 'كادر وظيفي';
            const workType = document.querySelector('input[name="addWorkType"]:checked')?.value || 'fixed';

            const generatedEmail = `${empCode.toLowerCase()}@${currentOrgCode.toLowerCase()}.prismtrust.sa`;
            const generatedPassword = currentOrgCode.length >= 6 ? currentOrgCode : `${currentOrgCode}_123`;

            try {
                // إنشاء حساب في Firebase Auth عبر التطبيق الثانوي (مع تجاوز خطأ وجود الإيميل مسبقاً)
                try {
                    await createUserWithEmailAndPassword(secondaryAuth, generatedEmail, generatedPassword);
                    await signOut(secondaryAuth);
                } catch (authErr) {
                    if (authErr.code !== 'auth/email-already-in-use') {
                        console.warn("Secondary auth warning:", authErr);
                    }
                }

                // تجهيز بيانات الموظف
                const newEmpDoc = {
                    name: name,
                    employeeId: empCode,
                    employeeCode: empCode,
                    orgCode: currentOrgCode,
                    jobTitle: jobTitle,
                    role: jobTitle,
                    department: department,
                    workType: workType,
                    boundDeviceId: null,
                    deviceId: "",
                    deviceFingerprint: "",
                    deviceModel: "",
                    deviceName: "",
                    status: "active",
                    statusAr: "نشط",
                    isActive: true,
                    email: generatedEmail,
                    createdAt: serverTimestamp()
                };

                // إذا كان نظام العمل بالساعات / ورديات متغيرة، نحفظ نصاب الساعات والجدول الأسبوعي
                if (workType === 'hourly') {
                    const scheduleData = getSchedulePayloadFromUI('add');
                    newEmpDoc.workSystem = scheduleData.workSystem;
                    newEmpDoc.totalWeeklyHours = scheduleData.totalWeeklyHours;
                    newEmpDoc.targetWeeklyHours = scheduleData.targetWeeklyHours;
                    newEmpDoc.weeklySchedule = scheduleData.weeklySchedule; // Array متوافق 100% مع الأندرويد
                    newEmpDoc.weeklyScheduleMap = scheduleData.weeklyScheduleMap;
                } else {
                    newEmpDoc.workType = 'fixed';
                    newEmpDoc.workSystem = "دوام كامل 8 ساعات";
                    newEmpDoc.totalWeeklyHours = 40;
                    newEmpDoc.targetWeeklyHours = 40;
                }

                // حفظ وثيقة الموظف في مجموعة "employees"
                await setDoc(doc(db, "employees", empCode), newEmpDoc, { merge: true });

                // وحفظها أيضاً في مسارات /organizations/{orgId}/employees/{empCode}
                if (currentOrgCode) {
                    try {
                        await setDoc(doc(db, "organizations", currentOrgCode, "employees", empCode), newEmpDoc, { merge: true });
                    } catch (e1) {
                        console.warn("Could not write to organizations/employees:", e1);
                    }
                    try {
                        await setDoc(doc(db, "Organizations", currentOrgCode, "employees", empCode), newEmpDoc, { merge: true });
                    } catch (e2) {
                        console.warn("Could not write to Organizations/employees:", e2);
                    }
                }

                showToast(`تم تسجيل واعتماد الموظف (${name} - ${empCode}) بنجاح في المنظومة.`, 'success');
                addEmployeeForm.reset();

                // إعادة ضبط واجهة نوع نظام العمل إلى الافتراضي
                const fixedRadio = document.querySelector('input[name="addWorkType"][value="fixed"]');
                if (fixedRadio) fixedRadio.checked = true;
                if (addWorkTypeFixedCard) addWorkTypeFixedCard.classList.add('active');
                if (addWorkTypeHourlyCard) addWorkTypeHourlyCard.classList.remove('active');
                if (addScheduleContainer) addScheduleContainer.style.display = 'none';
                renderScheduleTable('add', createDefaultSchedule());
            } catch (error) {
                console.error("Error creating employee:", error);
                showToast('تعذر تسجيل الموظف حالياً: ' + error.message, 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = 'تسجيل واعتماد الموظف';
            }
        });
    }


    // 5. عداد "حضور اليوم" وسجل الحضور اللحظي وتصدير تقارير Excel / CSV
    const reportsTableBody = document.querySelector('#reportsTable tbody');
    const overviewTableBody = document.querySelector('#overviewAttendanceTable tbody');
    const todayAttendanceStat = document.getElementById('todayAttendanceCount');
    const exportExcelBtn = document.getElementById('exportExcelBtn');
    const monthlyTotalHoursStat = document.getElementById('monthlyTotalHoursStat');
    const monthlyTotalHoursSubtext = document.getElementById('monthlyTotalHoursSubtext');

    // ========================================================
    // دوال حساب الساعات الفعلية المنجزة والمدة (Actual Worked Hours)
    // ========================================================
    function parseTimeToMinutes(timeStr) {
        if (!timeStr || typeof timeStr !== 'string') return null;
        const clean = timeStr.trim();
        if (clean === '-' || clean === '' || clean.toLowerCase() === 'null') return null;

        // في حال كان التاريخ بصيغة ISO كاملة
        if (clean.includes('T')) {
            const d = new Date(clean);
            if (!isNaN(d.getTime())) {
                return d.getHours() * 60 + d.getMinutes();
            }
        }

        // تمييز علامات المساء والصباح (عربي وإنجليزي)
        const isPM = /(م|مساء|pm)/i.test(clean) && !/(ص|صباح|am)/i.test(clean);
        const isAM = /(ص|صباح|am)/i.test(clean);

        // تحويل الأرقام العربية المشرقية (٠-٩) إن وجدت إلى لاتينية
        const normalized = clean.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));

        const match = normalized.match(/(\d{1,2}):(\d{2})/);
        if (!match) return null;

        let h = parseInt(match[1], 10);
        const m = parseInt(match[2], 10);
        if (isNaN(h) || isNaN(m)) return null;

        if (isPM && h < 12) h += 12;
        if (isAM && h === 12) h = 0;

        return h * 60 + m;
    }

    function formatMinutesToDuration(totalMinutes) {
        if (!totalMinutes || totalMinutes <= 0) {
            return { minutes: 0, hoursDecimal: 0, formattedText: '-', isInProgress: false };
        }
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;

        let text = '';
        if (hours > 0 && minutes > 0) {
            const hoursWord = (hours >= 3 && hours <= 10) ? 'ساعات' : 'ساعة';
            text = `${hours} ${hoursWord} و ${minutes} دقيقة`;
        } else if (hours > 0) {
            const hoursWord = (hours >= 3 && hours <= 10) ? 'ساعات' : 'ساعة';
            text = `${hours} ${hoursWord}`;
        } else {
            text = `${minutes} دقيقة`;
        }

        return {
            minutes: totalMinutes,
            hoursDecimal: Math.round((totalMinutes / 60) * 10) / 10,
            formattedText: text,
            isInProgress: false
        };
    }

    function calculateWorkedDuration(record, checkInTimeStr, checkOutTimeStr) {
        if (!record) return { minutes: 0, hoursDecimal: 0, formattedText: '-', isInProgress: false };

        // 1. فحص الحقول المجهزة مباشرة من تطبيق الأندرويد إن وجدت
        if (typeof record.workedMinutes === 'number' && record.workedMinutes > 0) {
            return formatMinutesToDuration(record.workedMinutes);
        }
        if (typeof record.durationMinutes === 'number' && record.durationMinutes > 0) {
            return formatMinutesToDuration(record.durationMinutes);
        }
        if (typeof record.actualHours === 'number' && record.actualHours > 0) {
            return formatMinutesToDuration(Math.round(record.actualHours * 60));
        }
        if (typeof record.workedHours === 'number' && record.workedHours > 0) {
            return formatMinutesToDuration(Math.round(record.workedHours * 60));
        }

        // 2. فحص الطوابع الزمنية الدقيقة (Timestamps)
        const inTs = record.checkInTimestamp || record.inTimestamp;
        const outTs = record.checkOutTimestamp || record.outTimestamp;
        if (inTs && outTs) {
            const inMs = inTs.seconds ? inTs.seconds * 1000 : (new Date(inTs).getTime() || 0);
            const outMs = outTs.seconds ? outTs.seconds * 1000 : (new Date(outTs).getTime() || 0);
            if (inMs > 0 && outMs > inMs) {
                const diffMin = Math.round((outMs - inMs) / 60000);
                if (diffMin > 0) {
                    return formatMinutesToDuration(diffMin);
                }
            }
        }

        // 3. فحص نصوص أوقات الحضور والانصراف (مثلاً: "08:00" و "12:30")
        const inStr = (checkInTimeStr && checkInTimeStr !== '-') ? checkInTimeStr : (record.checkInTime || record.time);
        const outStr = (checkOutTimeStr && checkOutTimeStr !== '-') ? checkOutTimeStr : record.checkOutTime;

        if (inStr && outStr && inStr !== '-' && outStr !== '-') {
            const inMin = parseTimeToMinutes(inStr);
            const outMin = parseTimeToMinutes(outStr);
            if (inMin !== null && outMin !== null) {
                let diff = outMin - inMin;
                if (diff < 0) {
                    // في حال تجاوز منتصف الليل أو الورديات المسائية
                    diff += 24 * 60;
                }
                if (diff > 0) {
                    return formatMinutesToDuration(diff);
                }
            }
        }

        // 4. فحص ما إذا كان الموظف حاضراً اليوم ولم ينصرف بعد (قيد العمل)
        const isOut = record.type === 'CHECK_OUT' || record.type === 'check_out' || (outStr && outStr !== '-') || !!record.checkOutTime || !!record.checkOutTimestamp;
        const hasIn = record.type === 'CHECK_IN' || record.type === 'check_in' || (inStr && inStr !== '-') || !!record.checkInTime || !!record.checkInTimestamp;

        if (hasIn && !isOut && isRecordFromToday(record)) {
            return {
                minutes: 0,
                hoursDecimal: 0,
                formattedText: 'قيد العمل حالياً ⏳',
                isInProgress: true
            };
        }

        return {
            minutes: 0,
            hoursDecimal: 0,
            formattedText: '-',
            isInProgress: false
        };
    }

    function getCurrentlyFilteredAttendanceRecords() {
        const searchInput = document.getElementById('reportsSearchInput');
        const dateInput = document.getElementById('reportsDateFilter');

        const cleanSearch = (searchInput?.value || '').trim().toLowerCase();
        const filterDate = (dateInput?.value || '').trim();

        if (!cleanSearch && !filterDate) {
            return latestAttendanceRecords;
        }

        return latestAttendanceRecords.filter((rec) => {
            const empCode = String(rec.employeeId || rec.employeeCode || rec.empCode || '').toLowerCase();
            const cachedEmp = employeesCache.get(empCode);
            const empName = String(rec.employeeName || rec.name || cachedEmp?.name || '').toLowerCase();
            const { dateStr } = formatDateAndTime(rec.timestamp || rec.createdAt || rec.date || rec.isoDate);
            const recDate = rec.isoDate || rec.date || dateStr;
            const statusText = String(translateAttendanceStatus(rec.status, rec.type)).toLowerCase();

            const matchSearch = !cleanSearch || (
                empName.includes(cleanSearch) ||
                empCode.includes(cleanSearch) ||
                statusText.includes(cleanSearch)
            );
            const matchDate = !filterDate || (recDate === filterDate);
            return matchSearch && matchDate;
        });
    }

    function prepareAndPrintOfficialReport() {
        const printArea = document.getElementById('officialPrintArea');
        if (!printArea) return;

        const recordsToPrint = getCurrentlyFilteredAttendanceRecords();
        if (!recordsToPrint || recordsToPrint.length === 0) {
            showToast('لا توجد سجلات مطابقة للطباعة حالياً.', 'info');
            return;
        }

        const orgName = localStorage.getItem('orgName') || 'المنشأة المعتمدة';
        const logoData = localStorage.getItem('logo') || localStorage.getItem('logoUrl') || '';
        const dateInput = document.getElementById('reportsDateFilter');
        const filterDateVal = dateInput?.value || '';

        const printOrgName = document.getElementById('printOrgName');
        const printOrgLogo = document.getElementById('printOrgLogo');
        const printDate = document.getElementById('printDate');
        const printFilterDate = document.getElementById('printFilterDate');
        const printTotalRecords = document.getElementById('printTotalRecords');
        const printTableBody = document.getElementById('printTableBody');
        const printSummaryTotalHours = document.getElementById('printSummaryTotalHours');

        if (printOrgName) printOrgName.textContent = orgName;
        if (printOrgLogo) {
            if (logoData) {
                printOrgLogo.src = logoData;
                printOrgLogo.style.display = 'block';
            } else {
                printOrgLogo.style.display = 'none';
            }
        }

        const now = new Date();
        const nowFormatted = `${now.toLocaleDateString('ar-SA')} م - ${now.toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' })}`;
        if (printDate) printDate.textContent = nowFormatted;

        if (printFilterDate) {
            printFilterDate.textContent = filterDateVal
                ? `تاريخ محدد: ${filterDateVal}`
                : `كافة السجلات المسجلة (حتى تاريخ ${getTodayIsoDate()})`;
        }

        if (printTotalRecords) printTotalRecords.textContent = recordsToPrint.length;

        if (printTableBody) {
            printTableBody.innerHTML = '';
            let totalWorkedMinutes = 0;

            recordsToPrint.forEach((record, index) => {
                const empCode = record.employeeId || record.employeeCode || record.empCode || '-';
                const cachedEmp = employeesCache.get(empCode);
                const empName = record.employeeName || record.name || cachedEmp?.name || '-';
                const branchName = record.branchName || record.locationName || orgName || '-';

                const { dateStr, timeStr } = formatDateAndTime(record.timestamp || record.createdAt || record.date || record.isoDate);
                const displayDate = record.isoDate || record.date || dateStr;

                const isCheckOut = record.type === 'CHECK_OUT' || record.type === 'check_out';
                const checkInTime = record.checkInTime || record.time || (!isCheckOut ? timeStr : '-') || '-';
                const checkOutTime = record.checkOutTime || (isCheckOut ? timeStr : '-') || '-';

                const durationInfo = calculateWorkedDuration(record, checkInTime, checkOutTime);
                if (durationInfo && durationInfo.minutes > 0) {
                    totalWorkedMinutes += durationInfo.minutes;
                }

                const statusText = translateAttendanceStatus(record.status, record.type);

                let geofenceStatus = record.geofenceStatus;
                if (!geofenceStatus) {
                    if (record.isMockLocation) {
                        geofenceStatus = 'محاكاة موقع غير موثوق';
                    } else if (record.isWithinGeofence === false) {
                        geofenceStatus = 'خارج النطاق المعتمد';
                    } else {
                        geofenceStatus = 'داخل النطاق المعتمد';
                    }
                }

                const durationText = durationInfo.isInProgress
                    ? 'قيد العمل'
                    : (durationInfo.minutes > 0 ? durationInfo.formattedText : '-');

                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td style="text-align: center; font-variant-numeric: tabular-nums;">${index + 1}</td>
                    <td style="font-weight: 600;">${empName}</td>
                    <td style="font-family: monospace; text-align: center;">${empCode}</td>
                    <td>${branchName}</td>
                    <td style="font-variant-numeric: tabular-nums; text-align: center;">${displayDate}</td>
                    <td style="font-variant-numeric: tabular-nums; text-align: center;">${checkInTime}</td>
                    <td style="font-variant-numeric: tabular-nums; text-align: center;">${checkOutTime}</td>
                    <td style="text-align: center; font-weight: 600;">${durationText}</td>
                    <td style="text-align: center;">${statusText}</td>
                    <td style="text-align: center;">${geofenceStatus}</td>
                `;
                printTableBody.appendChild(tr);
            });

            if (printSummaryTotalHours) {
                const totalHours = Math.round((totalWorkedMinutes / 60) * 10) / 10;
                printSummaryTotalHours.textContent = totalHours;
            }
        }

        // إطلاق نافذة الطباعة الرسمية
        setTimeout(() => {
            window.print();
        }, 120);
    }

    if (exportExcelBtn) {
        exportExcelBtn.addEventListener('click', () => {
            if (!currentOrgFeatures.allowExcelExport) {
                showToast('خاصية تصدير تقارير Excel / CSV غير مشمولة في باقة الاشتراك الحالية.', 'error');
                return;
            }

            const recordsToExport = getCurrentlyFilteredAttendanceRecords();
            if (!recordsToExport || recordsToExport.length === 0) {
                showToast('لا توجد سجلات حضور مسجلة حالياً للتصدير.', 'info');
                return;
            }

            const headers = [
                'اسم الموظف / الكادر',
                'الرقم الوظيفي',
                'المقر / الموقع',
                'التاريخ',
                'وقت الحضور',
                'وقت الانصراف',
                'ساعات العمل الفعلية',
                'الحالة',
                'التحقق الجغرافي',
                'المسافة من المقر (متر)',
                'الجهاز المستخدم'
            ];

            const rows = recordsToExport.map((record) => {
                const empCode = record.employeeId || record.employeeCode || record.empCode || '-';
                const cachedEmp = employeesCache.get(empCode);
                const empName = record.employeeName || record.name || cachedEmp?.name || '-';
                const branchName = record.branchName || record.locationName || localStorage.getItem('orgName') || '-';
                const { dateStr, timeStr } = formatDateAndTime(record.timestamp || record.createdAt || record.date || record.isoDate);
                const displayDate = record.isoDate || record.date || dateStr;
                const isCheckOut = record.type === 'CHECK_OUT' || record.type === 'check_out';
                const checkInTime = record.checkInTime || record.time || (!isCheckOut ? timeStr : '-') || '-';
                const checkOutTime = record.checkOutTime || (isCheckOut ? timeStr : '-') || '-';
                const statusText = translateAttendanceStatus(record.status, record.type);

                const durInfo = calculateWorkedDuration(record, checkInTime, checkOutTime);
                const durationText = durInfo.isInProgress ? 'قيد العمل' : (durInfo.minutes > 0 ? durInfo.formattedText : '-');

                let geofenceStatus = record.geofenceStatus;
                if (!geofenceStatus) {
                    if (record.isMockLocation) {
                        geofenceStatus = 'محاكاة موقع غير موثوق';
                    } else if (record.isWithinGeofence === false) {
                        geofenceStatus = 'خارج النطاق المعتمد';
                    } else {
                        geofenceStatus = 'داخل النطاق المعتمد';
                    }
                }
                const rawDist = record.distanceMeters ?? record.distance;
                const distanceStr = (rawDist !== undefined && rawDist !== null && rawDist !== '')
                    ? `${Math.round(Number(rawDist))}`
                    : '-';
                const deviceModel = record.deviceName || record.deviceModel || record.deviceId || '-';

                return [
                    empName,
                    empCode,
                    branchName,
                    displayDate,
                    checkInTime,
                    checkOutTime,
                    durationText,
                    statusText,
                    geofenceStatus,
                    distanceStr,
                    deviceModel
                ].map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',');
            });

            // إضافة UTF-8 BOM (\uFEFF) في بداية الملف لضمان قراءة النصوص والأسماء العربية في Excel بدقة تامة 100%
            const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const downloadLink = document.createElement('a');
            downloadLink.href = url;
            downloadLink.setAttribute('download', `تقرير_الحضور_${currentOrgCode}_${getTodayIsoDate()}.csv`);
            document.body.appendChild(downloadLink);
            downloadLink.click();
            document.body.removeChild(downloadLink);
            URL.revokeObjectURL(url);

            showToast(`تم تصدير كشف الحضور (${recordsToExport.length} سجل) بصيغة Excel / CSV بنجاح.`, 'success');
        });
    }

    const printReportBtn = document.getElementById('printReportBtn');
    if (printReportBtn) {
        printReportBtn.addEventListener('click', () => {
            prepareAndPrintOfficialReport();
        });
    }

    function loadAttendanceLogs() {
        if (!currentOrgCode) return;

        const recordsMapA = new Map();
        const recordsMapB = new Map();

        function renderMergedAttendance() {
            const combined = new Map([...recordsMapB, ...recordsMapA]);
            const allRecords = Array.from(combined.values());

            // ترتيب السجلات من الأحدث للأقدم
            allRecords.sort((a, b) => {
                const tsA = a.timestamp || a.createdAt || a.checkInTimestamp;
                const tsB = b.timestamp || b.createdAt || b.checkInTimestamp;
                const tA = tsA?.seconds ? tsA.seconds * 1000 : (new Date(a.isoDate || a.date || 0).getTime() || 0);
                const tB = tsB?.seconds ? tsB.seconds * 1000 : (new Date(b.isoDate || b.date || 0).getTime() || 0);
                return tB - tA;
            });

            latestAttendanceRecords = allRecords;

            // حساب حضور اليوم
            const todayRecords = allRecords.filter(isRecordFromToday);
            if (todayAttendanceStat) {
                todayAttendanceStat.textContent = todayRecords.length;
            }

            // حساب إجمالي الساعات المنجزة هذا الشهر لكافة الأساتذة والموظفين
            let monthlyTotalMinutes = 0;
            let monthlyCompletedCount = 0;

            allRecords.forEach((rec) => {
                if (isRecordFromCurrentMonth(rec)) {
                    const isCheckOut = rec.type === 'CHECK_OUT' || rec.type === 'check_out';
                    const { dateStr, timeStr } = formatDateAndTime(rec.timestamp || rec.createdAt || rec.date || rec.isoDate);
                    const checkInTime = rec.checkInTime || rec.time || (!isCheckOut ? timeStr : '-') || '-';
                    const checkOutTime = rec.checkOutTime || (isCheckOut ? timeStr : '-') || '-';
                    const durInfo = calculateWorkedDuration(rec, checkInTime, checkOutTime);
                    if (durInfo && durInfo.minutes > 0) {
                        monthlyTotalMinutes += durInfo.minutes;
                        monthlyCompletedCount++;
                    }
                }
            });

            if (monthlyTotalHoursStat) {
                if (monthlyTotalMinutes === 0) {
                    monthlyTotalHoursStat.textContent = '0 س';
                    if (monthlyTotalHoursSubtext) {
                        monthlyTotalHoursSubtext.textContent = 'مجموع ساعات كافة الأساتذة والموظفين المنجزة';
                    }
                } else {
                    const h = Math.floor(monthlyTotalMinutes / 60);
                    const m = monthlyTotalMinutes % 60;
                    const hWord = (h >= 3 && h <= 10) ? 'ساعات' : 'ساعة';
                    const decHours = (monthlyTotalMinutes / 60).toFixed(1);

                    if (m === 0) {
                        monthlyTotalHoursStat.textContent = `${h} ${hWord}`;
                    } else {
                        monthlyTotalHoursStat.textContent = `${h} س و ${m} د`;
                    }

                    if (monthlyTotalHoursSubtext) {
                        monthlyTotalHoursSubtext.textContent = `إجمالي ${decHours} ساعة عمل معتمدة من واقع ${monthlyCompletedCount} فترة عمل مسجلة`;
                    }
                }
            }

            // دالة بناء صف سجل حضور
            function buildAttendanceRow(record, includeDateCol = true) {
                const empCode = record.employeeId || record.employeeCode || record.empCode || '-';
                const cachedEmp = employeesCache.get(empCode);
                const empName = record.employeeName || record.name || cachedEmp?.name || '-';
                const branchName = record.branchName || record.locationName || localStorage.getItem('orgName') || '-';

                const { dateStr, timeStr } = formatDateAndTime(record.timestamp || record.createdAt || record.date || record.isoDate);
                const displayDate = record.isoDate || record.date || dateStr;

                const isCheckOut = record.type === 'CHECK_OUT' || record.type === 'check_out';
                const checkInTime = record.checkInTime || record.time || (!isCheckOut ? timeStr : '-') || '-';
                const checkOutTime = record.checkOutTime || (isCheckOut ? timeStr : '-') || '-';

                // حساب المدة المنجزة فعلياً (وقت الانصراف - وقت الحضور)
                const durationInfo = calculateWorkedDuration(record, checkInTime, checkOutTime);
                let durationHtml = `<span style="color: var(--text-secondary);">-</span>`;
                if (durationInfo.isInProgress) {
                    durationHtml = `<span class="duration-badge in-progress">قيد العمل حالياً ⏳</span>`;
                } else if (durationInfo.minutes > 0) {
                    durationHtml = `<span class="duration-badge completed">⏱️ ${durationInfo.formattedText}</span>`;
                }

                const statusText = translateAttendanceStatus(record.status, record.type);

                let geofenceStatus = record.geofenceStatus;
                if (!geofenceStatus) {
                    if (record.isMockLocation) {
                        geofenceStatus = 'محاكاة موقع غير موثوق';
                    } else if (record.isWithinGeofence === false) {
                        geofenceStatus = 'خارج النطاق المعتمد';
                    } else {
                        geofenceStatus = 'داخل النطاق المعتمد';
                    }
                }
                const isAlertGeofence =
                    record.isMockLocation ||
                    record.isWithinGeofence === false ||
                    String(geofenceStatus).includes('خارج') ||
                    String(geofenceStatus).includes('غير موثوق') ||
                    String(geofenceStatus).includes('مزيف');

                const rawDist = record.distanceMeters ?? record.distance;
                const distanceStr = (rawDist !== undefined && rawDist !== null && rawDist !== '')
                    ? `${Math.round(Number(rawDist))} م`
                    : '-';
                const deviceModel = record.deviceName || record.deviceModel || record.deviceId || '-';

                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td>${empName}</td>
                    <td style="font-family: monospace;">${empCode}</td>
                    <td>${branchName}</td>
                    ${includeDateCol ? `<td style="font-variant-numeric: tabular-nums;">${displayDate}</td>` : ''}
                    <td style="color: var(--emerald-green); font-variant-numeric: tabular-nums;">${checkInTime}</td>
                    <td style="color: var(--neon-cyan); font-variant-numeric: tabular-nums;">${checkOutTime}</td>
                    <td>${durationHtml}</td>
                    <td>${statusText}</td>
                    <td style="color: ${isAlertGeofence ? 'var(--danger)' : 'var(--emerald-green)'};">${geofenceStatus}</td>
                    <td style="font-variant-numeric: tabular-nums;">${distanceStr}</td>
                    <td style="font-family: monospace; font-size: 0.85rem;">${deviceModel}</td>
                `;
                return tr;
            }

            // تطبيق التصفية السريعة في الذاكرة (In-Memory Filter)
            const searchInput = document.getElementById('reportsSearchInput');
            const dateInput = document.getElementById('reportsDateFilter');
            const searchCountEl = document.getElementById('reportsSearchCount');

            const cleanSearch = (searchInput?.value || '').trim().toLowerCase();
            const filterDate = (dateInput?.value || '').trim();

            let recordsToDisplay = allRecords;
            if (cleanSearch || filterDate) {
                recordsToDisplay = allRecords.filter((rec) => {
                    const empCode = String(rec.employeeId || rec.employeeCode || rec.empCode || '').toLowerCase();
                    const cachedEmp = employeesCache.get(empCode);
                    const empName = String(rec.employeeName || rec.name || cachedEmp?.name || '').toLowerCase();
                    const { dateStr } = formatDateAndTime(rec.timestamp || rec.createdAt || rec.date || rec.isoDate);
                    const recDate = rec.isoDate || rec.date || dateStr;
                    const statusText = String(translateAttendanceStatus(rec.status, rec.type)).toLowerCase();

                    const matchSearch = !cleanSearch || (
                        empName.includes(cleanSearch) ||
                        empCode.includes(cleanSearch) ||
                        statusText.includes(cleanSearch)
                    );

                    const matchDate = !filterDate || (recDate === filterDate);

                    return matchSearch && matchDate;
                });
            }

            if (searchCountEl) {
                if (cleanSearch || filterDate) {
                    searchCountEl.textContent = `(المطابق: ${recordsToDisplay.length} من إجمالي ${allRecords.length})`;
                } else {
                    searchCountEl.textContent = allRecords.length > 0 ? `(عرض أحدث ${allRecords.length} حركة حضور)` : '';
                }
            }

            // تحديث جدول التقارير الكامل باستخدام DocumentFragment للرسم الفوري بـ Reflow واحد
            if (reportsTableBody) {
                reportsTableBody.innerHTML = '';
                if (recordsToDisplay.length === 0) {
                    const emptyMsg = (cleanSearch || filterDate)
                        ? 'لا توجد سجلات مطابقة لمعايير البحث والتصفية المحددة.'
                        : 'لا توجد سجلات حضور مسجلة حتى الآن';
                    reportsTableBody.innerHTML = `<tr><td colspan="11" class="empty-state-cell">${emptyMsg}</td></tr>`;
                } else {
                    const fragment = document.createDocumentFragment();
                    recordsToDisplay.forEach((rec) => {
                        fragment.appendChild(buildAttendanceRow(rec, true));
                    });
                    reportsTableBody.appendChild(fragment);
                }
            }

            // تحديث جدول النظرة العامة باستخدام DocumentFragment
            if (overviewTableBody) {
                overviewTableBody.innerHTML = '';
                const listToShow = todayRecords.length > 0 ? todayRecords : allRecords.slice(0, 10);
                if (listToShow.length === 0) {
                    overviewTableBody.innerHTML = `<tr><td colspan="10" class="empty-state-cell">لا توجد حركات حضور مسجلة اليوم حتى هذه اللحظة.</td></tr>`;
                } else {
                    const overviewFragment = document.createDocumentFragment();
                    listToShow.forEach((rec) => {
                        overviewFragment.appendChild(buildAttendanceRow(rec, false));
                    });
                    overviewTableBody.appendChild(overviewFragment);
                }
            }
        }

        // استماع لحظي لمجموعة "attendance" بحد أقصى ذكي (limit 200) لتسريع الجلب وتخفيض الضغط
        const qAttendance = query(collection(db, "attendance"), where("orgCode", "==", currentOrgCode), limit(200));
        const unsubAttendance = onSnapshot(qAttendance, (snapshot) => {
            recordsMapB.clear();
            snapshot.forEach((docSnap) => {
                recordsMapB.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
            });
            renderMergedAttendance();
        }, (err) => {
            if (err.name === 'AbortError' || err.code === 'cancelled') return;
            console.error("Error listening to attendance:", err);
        });
        registerUnsub(unsubAttendance);

        // استماع لحظي لمجموعة "attendance_records" بحد أقصى ذكي (limit 200)
        const qRecords = query(collection(db, "attendance_records"), where("orgCode", "==", currentOrgCode), limit(200));
        const unsubRecords = onSnapshot(qRecords, (snapshot) => {
            recordsMapA.clear();
            snapshot.forEach((docSnap) => {
                recordsMapA.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
            });
            renderMergedAttendance();
        }, (err) => {
            if (err.name === 'AbortError' || err.code === 'cancelled') return;
        });
        registerUnsub(unsubRecords);

        // ربط أحداث البحث والتصفية بـ Debounce لتشغيل فوري وسلس
        const reportsSearch = document.getElementById('reportsSearchInput');
        if (reportsSearch && !reportsSearch._hasBoundEvent) {
            reportsSearch._hasBoundEvent = true;
            reportsSearch.addEventListener('input', debounce(() => {
                renderMergedAttendance();
            }, 120));
        }

        const reportsDate = document.getElementById('reportsDateFilter');
        if (reportsDate && !reportsDate._hasBoundEvent) {
            reportsDate._hasBoundEvent = true;
            reportsDate.addEventListener('change', () => {
                renderMergedAttendance();
            });
        }

        const resetDateBtn = document.getElementById('reportsResetDateBtn');
        if (resetDateBtn && !resetDateBtn._hasBoundEvent) {
            resetDateBtn._hasBoundEvent = true;
            resetDateBtn.addEventListener('click', () => {
                if (reportsDate) reportsDate.value = '';
                if (reportsSearch) reportsSearch.value = '';
                renderMergedAttendance();
            });
        }
    }

    // 6. قسم طلبات الإجازات والأعذار ("leave_requests")
    const leavesTableBody = document.querySelector('#leavesTable tbody');
    const pendingLeavesStat = document.getElementById('pendingLeavesCount');

    function loadLeaveRequests() {
        if (!currentOrgCode) return;
        const q = query(collection(db, "leave_requests"), where("orgCode", "==", currentOrgCode), limit(100));

        const unsubLeaves = onSnapshot(q, (snapshot) => {
            let pendingCount = 0;
            if (leavesTableBody) {
                leavesTableBody.innerHTML = '';
                if (snapshot.empty) {
                    leavesTableBody.innerHTML = `<tr><td colspan="7" class="empty-state-cell">لا توجد طلبات إجازة أو استئذان مسجلة حالياً.</td></tr>`;
                } else {
                    const docs = [];
                    snapshot.forEach((docSnap) => {
                        docs.push({ id: docSnap.id, ...docSnap.data() });
                    });

                    docs.sort((a, b) => {
                        const tsA = a.timestamp || a.createdAt;
                        const tsB = b.timestamp || b.createdAt;
                        const tA = tsA?.seconds ? tsA.seconds * 1000 : 0;
                        const tB = tsB?.seconds ? tsB.seconds * 1000 : 0;
                        return tB - tA;
                    });

                    const fragment = document.createDocumentFragment();

                    docs.forEach((req) => {
                        const docId = req.id;
                        const statusAr = translateLeaveStatus(req.status);
                        if (statusAr === 'قيد المراجعة') {
                            pendingCount++;
                        }

                        const empCode = req.employeeId || req.employeeCode || req.empCode || '-';
                        const empName = req.employeeName || req.name || employeesCache.get(empCode)?.name || '-';
                        const requestType = translateLeaveType(req.type || req.leaveType || req.requestType);

                        const { dateStr } = formatDateAndTime(req.date || req.startDate || req.isoDate || req.timestamp || req.createdAt);
                        let displayDate = req.date || req.isoDate || dateStr;
                        if (req.startDate && req.endDate && req.startDate !== req.endDate) {
                            displayDate = `${req.startDate} → ${req.endDate}`;
                        } else if (req.startDate) {
                            displayDate = req.startDate;
                        }

                        const reason = req.reason || req.notes || req.details || req.note || '-';

                        let statusColor = 'var(--neon-cyan)';
                        if (statusAr === 'مقبول') statusColor = 'var(--emerald-green)';
                        if (statusAr === 'مرفوض') statusColor = 'var(--danger)';

                        let actionHtml = '';
                        if (statusAr === 'مقبول') {
                            actionHtml = `
                                <div class="action-decision-container">
                                    <span class="badge-decision approved">معتمد ✓</span>
                                    <button type="button" class="btn-revert-action leave-action-btn" data-id="${docId}" data-action="reject" title="تعديل القرار الإداري إلى رفض">إلغاء الاعتماد</button>
                                </div>
                            `;
                        } else if (statusAr === 'مرفوض') {
                            actionHtml = `
                                <div class="action-decision-container">
                                    <span class="badge-decision rejected">مرفوض ✗</span>
                                    <button type="button" class="btn-revert-action leave-action-btn" data-id="${docId}" data-action="approve" title="تعديل القرار الإداري إلى قبول">إعادة اعتماد</button>
                                </div>
                            `;
                        } else {
                            actionHtml = `
                                <div class="action-group">
                                    <button type="button" class="btn-sm btn-accept leave-action-btn" data-id="${docId}" data-action="approve">اعتماد</button>
                                    <button type="button" class="btn-sm btn-reject leave-action-btn" data-id="${docId}" data-action="reject">رفض</button>
                                </div>
                            `;
                        }

                        const tr = document.createElement('tr');
                        tr.innerHTML = `
                            <td>${empName}</td>
                            <td style="font-family: monospace;">${empCode}</td>
                            <td>${requestType}</td>
                            <td style="font-variant-numeric: tabular-nums;">${displayDate}</td>
                            <td>${reason}</td>
                            <td style="color: ${statusColor}; font-weight: 600;">${statusAr}</td>
                            <td>${actionHtml}</td>
                        `;
                        fragment.appendChild(tr);
                    });

                    leavesTableBody.appendChild(fragment);
                }
            }
            if (pendingLeavesStat) {
                pendingLeavesStat.textContent = pendingCount;
            }
        }, (error) => {
            if (error.name === 'AbortError' || error.code === 'cancelled') return;
            console.error("Error loading leave requests:", error);
        });
        registerUnsub(unsubLeaves);

        if (leavesTableBody) {
            leavesTableBody.addEventListener('click', async (e) => {
                const btn = e.target.closest('.leave-action-btn');
                if (!btn) return;

                if (!currentOrgFeatures.allowLeaveRequests) {
                    showToast('وحدة طلبات الإجازات والاستئذانات غير مشمولة في باقة اشتراك المنشأة.', 'error');
                    return;
                }

                const docId = btn.getAttribute('data-id');
                const action = btn.getAttribute('data-action');
                const isApprove = action === 'approve';
                const statusEn = isApprove ? 'approved' : 'rejected';
                const statusAr = isApprove ? 'مقبول' : 'مرفوض';

                btn.disabled = true;
                try {
                    await updateDoc(doc(db, "leave_requests", docId), {
                        status: statusEn,
                        statusAr: statusAr,
                        statusEn: statusEn,
                        isApproved: isApprove,
                        reviewedAt: serverTimestamp()
                    });
                    showToast(`تم تسجيل القرار الإداري: (${statusAr}) بنجاح.`, 'success');
                } catch (err) {
                    console.error("Error updating leave request:", err);
                    showToast('تعذر تحديث حالة الطلب حالياً. يرجى المحاولة لاحقاً.', 'error');
                    btn.disabled = false;
                }
            });
        }
    }

    // 7. قسم التنبيهات الأمنية ("security_alerts") المتوافق مع تطبيق الأندرويد
    const securityAlertsTableBody = document.querySelector('#securityAlertsTable tbody');
    const securityAlertsStat = document.getElementById('securityAlertsCount');

    function loadSecurityAlerts() {
        if (!currentOrgCode) return;
        const q = query(collection(db, "security_alerts"), where("orgCode", "==", currentOrgCode), limit(100));

        const unsubAlerts = onSnapshot(q, (snapshot) => {
            let unresolvedCount = 0;

            if (securityAlertsTableBody) {
                securityAlertsTableBody.innerHTML = '';
                if (snapshot.empty) {
                    securityAlertsTableBody.innerHTML = `<tr><td colspan="7" class="empty-state-cell">لم يتم رصد أي محاولات تحايل مكاني أو تجاوزات أمنية. سجل الانضباط منتظم تماماً.</td></tr>`;
                } else {
                    const alerts = [];
                    snapshot.forEach((docSnap) => {
                        alerts.push({ id: docSnap.id, ...docSnap.data() });
                    });

                    alerts.sort((a, b) => {
                        const tsA = a.timestamp || a.createdAt;
                        const tsB = b.timestamp || b.createdAt;
                        const tA = tsA?.seconds ? tsA.seconds * 1000 : 0;
                        const tB = tsB?.seconds ? tsB.seconds * 1000 : 0;
                        return tB - tA;
                    });

                    const fragment = document.createDocumentFragment();

                    alerts.forEach((alertData) => {
                        const docId = alertData.id;
                        const isResolved = alertData.isResolved === true || alertData.status === 'resolved';
                        if (!isResolved) {
                            unresolvedCount++;
                        }

                        const empCode = alertData.employeeId || alertData.employeeCode || alertData.empCode || '-';
                        const empName = alertData.employeeName || alertData.name || employeesCache.get(empCode)?.name || '-';
                        const alertTypeLabel = translateAlertType(alertData.alertType || alertData.type);

                        const descParts = [
                            alertData.description || alertData.message || alertData.reason || alertData.details,
                            alertData.deviceModel || alertData.deviceName ? `الجهاز: ${alertData.deviceModel || alertData.deviceName}` : '',
                            (alertData.lat ?? alertData.latitude) !== undefined
                                ? `(${Number(alertData.lat ?? alertData.latitude).toFixed(5)}, ${Number(alertData.lng ?? alertData.longitude).toFixed(5)})`
                                : ''
                        ].filter(Boolean);
                        const descriptionText = descParts.join(' · ') || '-';

                        const sevInfo = translateSeverity(alertData.severity);

                        const { dateStr, timeStr } = formatDateAndTime(alertData.timestamp || alertData.createdAt || alertData.date, alertData.time);
                        const dateTimeDisplay = alertData.date
                            ? `${alertData.date} ${alertData.time || ''}`.trim()
                            : `${dateStr} ${timeStr !== '-' ? timeStr : ''}`.trim();

                        const resolutionHtml = isResolved
                            ? `<span style="color: var(--emerald-green); font-weight: 600;">تمت المعالجة ✓</span>`
                            : `<div class="action-group" style="align-items: center;">
                                   <span style="color: var(--danger); font-size: 0.85rem; margin-left: 6px;">بانتظار المراجعة</span>
                                   <button type="button" class="btn-sm btn-accept resolve-alert-btn" data-id="${docId}">اعتماد المعالجة</button>
                               </div>`;

                        const tr = document.createElement('tr');
                        tr.innerHTML = `
                            <td>${empName}</td>
                            <td style="font-family: monospace;">${empCode}</td>
                            <td style="color: var(--danger); font-weight: 600;">${alertTypeLabel}</td>
                            <td style="font-size: 0.9rem;">${descriptionText}</td>
                            <td style="color: ${sevInfo.color}; font-weight: 600;">${sevInfo.label}</td>
                            <td style="font-variant-numeric: tabular-nums;">${dateTimeDisplay || '-'}</td>
                            <td>${resolutionHtml}</td>
                        `;
                        fragment.appendChild(tr);
                    });

                    securityAlertsTableBody.appendChild(fragment);
                }
            }

            if (securityAlertsStat) {
                securityAlertsStat.textContent = unresolvedCount;
            }
        }, (error) => {
            if (error.name === 'AbortError' || error.code === 'cancelled') return;
            console.error("Error loading security alerts:", error);
        });
        registerUnsub(unsubAlerts);

        // حدث اعتماد معالجة التنبيه الأمني
        if (securityAlertsTableBody) {
            securityAlertsTableBody.addEventListener('click', async (e) => {
                const btn = e.target.closest('.resolve-alert-btn');
                if (!btn) return;

                const docId = btn.getAttribute('data-id');
                btn.disabled = true;
                btn.textContent = 'جاري التحديث...';

                try {
                    await updateDoc(doc(db, "security_alerts", docId), {
                        isResolved: true,
                        status: "resolved",
                        resolvedAt: serverTimestamp()
                    });
                    showToast('تمت معالجة التنبيه وتأكيد التحقق الأمني بنجاح.', 'success');
                } catch (err) {
                    console.error("Error resolving security alert:", err);
                    showToast('تعذر تحديث حالة التنبيه حالياً. يرجى المحاولة لاحقاً.', 'error');
                    btn.disabled = false;
                    btn.textContent = 'اعتماد المعالجة';
                }
            });
        }
    }

    // 8. قسم التعاميم والقرارات الإدارية
    const announcementForm = document.getElementById('announcementForm');
    const clearAnnouncementBtn = document.getElementById('clearAnnouncementBtn');
    const announcementsTableBody = document.querySelector('#announcementsTable tbody');

    function loadAnnouncements() {
        if (!currentOrgCode) return;
        const q = query(collection(db, "announcements"), where("orgCode", "==", currentOrgCode), limit(50));

        const unsubAnnouncements = onSnapshot(q, (snapshot) => {
            if (!announcementsTableBody) return;
            announcementsTableBody.innerHTML = '';

            if (snapshot.empty) {
                announcementsTableBody.innerHTML = `<tr><td colspan="4" class="empty-state-cell">لا توجد تعاميم أو قرارات سابقة مسجلة في الأرشيف.</td></tr>`;
                return;
            }

            const items = [];
            snapshot.forEach((docSnap) => {
                items.push({ id: docSnap.id, ...docSnap.data() });
            });

            items.sort((a, b) => {
                const tsA = a.timestamp || a.createdAt;
                const tsB = b.timestamp || b.createdAt;
                const tA = tsA?.seconds ? tsA.seconds * 1000 : 0;
                const tB = tsB?.seconds ? tsB.seconds * 1000 : 0;
                return tB - tA;
            });

            const fragment = document.createDocumentFragment();

            items.forEach((item) => {
                const title = item.title || item.announcementTitle || 'تعميم إداري';
                const body = item.content || item.message || item.announcement || item.body || '-';
                const isHigh = item.priority === 'high' || item.isImportant === true;
                const priorityLabel = isHigh ? 'هام وعاجل' : 'اعتيادي';
                const priorityColor = isHigh ? 'var(--danger)' : 'var(--emerald-green)';

                const { dateStr, timeStr } = formatDateAndTime(item.timestamp || item.createdAt || item.date);
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td style="font-weight: 600; color: var(--neon-cyan);">${title}</td>
                    <td>${body}</td>
                    <td style="color: ${priorityColor}; font-weight: 600;">${priorityLabel}</td>
                    <td style="font-variant-numeric: tabular-nums;">${item.date || dateStr} ${timeStr !== '-' ? timeStr : ''}</td>
                `;
                fragment.appendChild(tr);
            });

            announcementsTableBody.appendChild(fragment);
        }, (err) => {
            if (err.name === 'AbortError' || err.code === 'cancelled') return;
        });
        registerUnsub(unsubAnnouncements);
    }

    if (announcementForm) {
        announcementForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!currentOrgFeatures.allowAnnouncements) {
                showToast('خاصية بث التعاميم الإدارية غير مشمولة في باقة اشتراك المنشأة.', 'error');
                return;
            }

            const title = document.getElementById('announcementTitle').value.trim();
            const text = document.getElementById('announcementText').value.trim();
            const priority = document.getElementById('announcementPriority')?.value || 'normal';
            if (!text) return;

            const submitBtn = announcementForm.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'جاري النشر والتعميم...';

            const todayIso = getTodayIsoDate();

            try {
                const orgUpdate = {
                    announcement: text,
                    announcementTitle: title,
                    announcementPriority: priority,
                    announcementDate: todayIso,
                    announcementTimestamp: serverTimestamp()
                };

                await Promise.all([
                    setDoc(doc(db, "Organizations", currentOrgCode), orgUpdate, { merge: true }),
                    addDoc(collection(db, "announcements"), {
                        orgCode: currentOrgCode,
                        title: title,
                        content: text,
                        message: text,
                        body: text,
                        announcement: text,
                        priority: priority,
                        isImportant: priority === 'high',
                        isActive: true,
                        date: todayIso,
                        timestamp: serverTimestamp(),
                        createdAt: serverTimestamp()
                    })
                ]);

                const fallbackRef = doc(db, "organizations", currentOrgCode);
                const fallbackSnap = await getDoc(fallbackRef);
                if (fallbackSnap.exists()) {
                    await setDoc(fallbackRef, orgUpdate, { merge: true });
                }

                showToast('تم نشر القرار الإداري بنجاح وإتاحته لمنسوبي المنشأة.', 'success');
                announcementForm.reset();
            } catch (err) {
                console.error("Error publishing announcement:", err);
                showToast('تعذر نشر التعميم الإداري حالياً. يرجى المحاولة لاحقاً.', 'error');
            } finally {
                submitBtn.disabled = !currentOrgFeatures.allowAnnouncements;
                submitBtn.textContent = 'نشر وتعميم القرار';
            }
        });
    }

    if (clearAnnouncementBtn) {
        clearAnnouncementBtn.addEventListener('click', async () => {
            if (!currentOrgFeatures.allowAnnouncements) {
                showToast('خاصية بث التعاميم الإدارية غير مشمولة في الباقة الحالية.', 'error');
                return;
            }
            clearAnnouncementBtn.disabled = true;
            try {
                const clearPayload = {
                    announcement: "",
                    announcementTitle: ""
                };
                await setDoc(doc(db, "Organizations", currentOrgCode), clearPayload, { merge: true });
                const fallbackRef = doc(db, "organizations", currentOrgCode);
                const fallbackSnap = await getDoc(fallbackRef);
                if (fallbackSnap.exists()) {
                    await setDoc(fallbackRef, clearPayload, { merge: true });
                }
                showToast('تم سحب التعميم الفعّال للمنشأة بنجاح.', 'info');
            } catch (err) {
                console.error("Error clearing announcement:", err);
                showToast('تعذر سحب التعميم حالياً.', 'error');
            } finally {
                clearAnnouncementBtn.disabled = !currentOrgFeatures.allowAnnouncements;
            }
        });
    }
});



