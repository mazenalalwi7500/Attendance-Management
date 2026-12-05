// js/auth.js
import { auth, db } from './firebase-config.js';
import {
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signInAnonymously
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// دالة مساعدة للبحث عن وثيقة المؤسسة في "Organizations" أولاً ثم الاحتياط في "organizations"
async function fetchOrganizationDoc(orgCode) {
    const primaryRef = doc(db, "Organizations", orgCode);
    const primarySnap = await getDoc(primaryRef);
    if (primarySnap.exists()) {
        return { exists: true, data: primarySnap.data(), collectionName: "Organizations" };
    }

    const fallbackRef = doc(db, "organizations", orgCode);
    const fallbackSnap = await getDoc(fallbackRef);
    if (fallbackSnap.exists()) {
        return { exists: true, data: fallbackSnap.data(), collectionName: "organizations" };
    }

    return { exists: false, data: null, collectionName: null };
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

// التحقق من صلاحية تاريخ انتهاء الاشتراك (مع استثناء الترخيص مدى الحياة)
function isSubscriptionExpired(orgData) {
    if (isLifetimeLicense(orgData)) {
        return false;
    }

    const subEnd = orgData?.subscription?.endDate || orgData?.subscriptionEnd || '';
    if (!subEnd) return false;
    const endStr = String(subEnd).trim();
    if (!endStr || endStr === 'lifetime' || endStr.includes('مدى الحياة')) return false;

    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(endStr)) {
        return endStr < todayIso;
    }

    const parsedEnd = new Date(endStr);
    if (!isNaN(parsedEnd.getTime())) {
        parsedEnd.setHours(23, 59, 59, 999);
        return parsedEnd.getTime() < now.getTime();
    }
    return false;
}

// تطبيق الهوية البصرية وحفظها في localStorage
function saveAndApplyBranding(orgCode, orgData) {
    const orgName = orgData.name || orgData.orgName || '';
    const themeColor = orgData.themeColor || orgData.primaryColor || '#00F0FF';
    const logoData = orgData.logo || orgData.logoUrl || '';
    const subObj = orgData.subscription || {};
    const lifetime = isLifetimeLicense(orgData);
    const orgType = lifetime
        ? (subObj.planName || orgData.orgType || 'ترخيص غير محدود · ملكية كاملة')
        : (orgData.orgType || subObj.planName || 'باقة المنشآت القياسية');
    const subscriptionEnd = lifetime
        ? 'ترخيص دائم غير محدد بمدة'
        : (subObj.endDate || orgData.subscriptionEnd || '');
    const isActive = orgData.isActive !== false && orgData.status !== 'suspended' && subObj.status !== 'suspended';

    localStorage.setItem('orgCode', orgCode);
    localStorage.setItem('orgAuthenticated', 'true');
    localStorage.setItem('orgName', orgName);
    localStorage.setItem('themeColor', themeColor);
    localStorage.setItem('primaryColor', themeColor);
    localStorage.setItem('logo', logoData);
    localStorage.setItem('logoUrl', logoData);
    localStorage.setItem('orgType', orgType);
    localStorage.setItem('subscriptionEnd', subscriptionEnd);
    localStorage.setItem('subscriptionPlan', subObj.planName || orgType || '');
    localStorage.setItem('subscriptionStatus', subObj.status || orgData.status || 'active');
    localStorage.setItem('isLifetime', String(lifetime));
    localStorage.setItem('maxEmployees', lifetime ? '0' : (subObj.maxEmployees !== undefined ? String(subObj.maxEmployees) : ''));
    localStorage.setItem('isActive', String(isActive));

    const root = document.documentElement;
    if (themeColor) {
        root.style.setProperty('--neon-cyan', themeColor);
    }

    const logoText = document.querySelector('.logo-text');
    if (logoText && orgName) {
        logoText.innerHTML = `<span>بوابة</span> <span class="neon-text floating-text" style="display: inline-block; margin-right: 8px; color: ${themeColor};">${orgName}</span>`;
    }

    const orgLoginLogo = document.getElementById('orgLoginLogo');
    if (orgLoginLogo) {
        if (logoData) {
            orgLoginLogo.src = logoData;
            orgLoginLogo.style.display = 'block';
        } else {
            orgLoginLogo.style.display = 'none';
        }
    }

    const subtitleEl = document.getElementById('orgLoginSubtitle');
    if (subtitleEl) {
        subtitleEl.textContent = orgType ? `لوحة الإدارة المعتمدة · ${orgType}` : 'لوحة إدارة الحضور والموارد البشرية';
    }
}

// ضمان تسجيل الدخول في Firebase Auth بالخلفية لتعمل الجلسة وصلاحيات Firestore دون خطأ
async function ensureFirebaseAuthSession(orgCode, rawPassword) {
    const adminEmail = `admin@${orgCode.toLowerCase()}.prismtrust.sa`;
    const authPassword = rawPassword.length >= 6 ? rawPassword : `${rawPassword}_prism`;

    try {
        await signInWithEmailAndPassword(auth, adminEmail, authPassword);
        return;
    } catch (signInErr) {
        if (
            signInErr.code === 'auth/user-not-found' ||
            signInErr.code === 'auth/invalid-credential' ||
            signInErr.code === 'auth/invalid-login-credentials'
        ) {
            try {
                await createUserWithEmailAndPassword(auth, adminEmail, authPassword);
                return;
            } catch (createErr) {
                if (createErr.code === 'auth/email-already-in-use') {
                    try {
                        await signInAnonymously(auth);
                    } catch (_) {
                        // الجلسة موثقة عبر وثيقة المؤسسة
                    }
                    return;
                }
            }
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const loginForm = document.getElementById('loginForm');
    if (!loginForm) return;

    const orgCodeInput = document.getElementById('orgCode');
    const logoText = document.querySelector('.logo-text');
    const orgLoginLogo = document.getElementById('orgLoginLogo');
    const subtitleEl = document.getElementById('orgLoginSubtitle');
    const loginMessage = document.getElementById('loginMessage');
    const root = document.documentElement;

    function showMessage(text, isError = true) {
        if (!loginMessage) return;
        loginMessage.style.display = 'block';
        loginMessage.style.background = isError ? 'rgba(255, 77, 77, 0.15)' : 'rgba(0, 230, 118, 0.15)';
        loginMessage.style.border = `1px solid ${isError ? 'var(--danger)' : 'var(--emerald-green)'}`;
        loginMessage.style.color = isError ? '#ffd6d6' : 'var(--emerald-green)';
        loginMessage.textContent = text;
    }

    function clearMessage() {
        if (loginMessage) {
            loginMessage.style.display = 'none';
            loginMessage.textContent = '';
        }
    }

    // تطبيق التخصيص (White-label) بمجرد إدخال كود المؤسسة ومغادرة الحقل
    orgCodeInput.addEventListener('blur', async (e) => {
        const code = e.target.value.trim().toUpperCase();
        if (code.length < 3) return;

        try {
            const result = await fetchOrganizationDoc(code);
            if (result.exists && result.data) {
                const orgData = result.data;
                const orgName = orgData.name || orgData.orgName || '';
                const themeColor = orgData.themeColor || orgData.primaryColor || '#00F0FF';
                const logoData = orgData.logo || orgData.logoUrl || '';
                const planOrType = orgData.subscription?.planName || orgData.orgType || '';

                root.style.setProperty('--neon-cyan', themeColor);
                if (orgName && logoText) {
                    logoText.innerHTML = `<span>بوابة</span> <span class="neon-text floating-text" style="display: inline-block; margin-right: 8px; color: ${themeColor};">${orgName}</span>`;
                }
                if (orgLoginLogo) {
                    if (logoData) {
                        orgLoginLogo.src = logoData;
                        orgLoginLogo.style.display = 'block';
                    } else {
                        orgLoginLogo.style.display = 'none';
                    }
                }
                if (subtitleEl) {
                    subtitleEl.textContent = planOrType ? `لوحة الإدارة المعتمدة · ${planOrType}` : 'لوحة إدارة الحضور والموارد البشرية';
                }
            } else {
                logoText.innerHTML = `<span>منظومة</span> <span class="neon-text floating-text" style="display: inline-block; margin-right: 8px;">إدارة الدوام</span>`;
                root.style.setProperty('--neon-cyan', '#00F0FF');
                if (orgLoginLogo) orgLoginLogo.style.display = 'none';
                if (subtitleEl) subtitleEl.textContent = 'بوابة تسجيل دخول مسؤولي المنشأة والكوادر الإدارية';
            }
        } catch (error) {
            if (error.name === 'AbortError' || error.code === 'cancelled') return;
            console.error("Error fetching org theme:", error);
        }
    });

    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearMessage();

        const submitBtn = loginForm.querySelector('button[type="submit"]');
        submitBtn.disabled = true;
        submitBtn.textContent = 'جاري التحقق من بيانات الدخول...';

        const orgCode = document.getElementById('orgCode').value.trim().toUpperCase();
        const password = document.getElementById('password').value.trim();

        try {
            let orgResult = null;
            try {
                orgResult = await fetchOrganizationDoc(orgCode);
            } catch (readErr) {
                if (readErr.code === 'permission-denied') {
                    await ensureFirebaseAuthSession(orgCode, password);
                    orgResult = await fetchOrganizationDoc(orgCode);
                } else {
                    throw readErr;
                }
            }

            // 1) التحقق من وجود المنشأة
            if (!orgResult || !orgResult.exists || !orgResult.data) {
                showMessage(`تعذر العثور على سجل لمنشأة بالرمز (${orgCode}). يرجى التحقق من صحة الرمز المدخل أو مراجعة إدارة تقنية المعلومات.`);
                return;
            }

            const orgData = orgResult.data;

            // 2) التحقق من حالة حساب المنشأة
            if (
                orgData.isActive === false ||
                orgData.status === 'suspended' ||
                orgData.subscription?.status === 'suspended'
            ) {
                showMessage('تم تعليق حساب المنشأة مؤقتاً. يرجى مراجعة إدارة المنظومة للاطلاع على حالة العقد واستئناف الخدمة.');
                return;
            }

            // التحقق من صلاحية الاشتراك
            if (isSubscriptionExpired(orgData)) {
                const endDisplay = orgData.subscription?.endDate || orgData.subscriptionEnd || '';
                showMessage(`انتهت فترة اشتراك المنشأة المعتمدة بتاريخ (${endDisplay}). يرجى تجديد العقد لاستعادة الصلاحيات التشغيلية.`);
                return;
            }

            // 3) التحقق من كلمة المرور الإدارية
            const storedPass = orgData.orgPass !== undefined
                ? String(orgData.orgPass)
                : (orgData.password !== undefined ? String(orgData.password) : null);

            if (storedPass !== null && storedPass !== '') {
                if (password !== storedPass) {
                    showMessage('كلمة المرور غير مطابقة. يرجى إعادة المحاولة والتأكد من مطابقة الرمز السري المعتمد للمنشأة.');
                    return;
                }
                await ensureFirebaseAuthSession(orgCode, password);
            } else {
                const adminEmail = `admin@${orgCode.toLowerCase()}.prismtrust.sa`;
                await signInWithEmailAndPassword(auth, adminEmail, password);
            }

            // 4) حفظ الهوية البصرية والتوجيه للوحة التحكم
            saveAndApplyBranding(orgCode, orgData);
            showMessage('تم التحقق بنجاح. جاري فتح لوحة الإدارة...', false);

            window.location.href = '/dashboard.html';
        } catch (error) {
            if (error.name === 'AbortError' || error.code === 'cancelled') return;
            console.error('Login failed:', error);

            if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password') {
                showMessage('بيانات تسجيل الدخول غير مطابقة. يُرجى التأكد من رمز المنشأة وكلمة المرور الإدارية.');
            } else {
                showMessage('تعذر تسجيل الدخول في الوقت الحالي. يُرجى التحقق من اتصال الإنترنت أو المحاولة لاحقاً.');
            }
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'تسجيل الدخول للمنظومة';
        }
    });
});


