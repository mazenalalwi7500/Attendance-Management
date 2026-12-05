// auth.js
// هذا الملف يحتوي على منطق تسجيل الدخول
// حالياً نستخدم بيانات وهمية (Mock Data) وبمجرد ربط Firebase سنقوم بتعديله

document.addEventListener('DOMContentLoaded', () => {
    const loginForm = document.getElementById('loginForm');

    loginForm.addEventListener('submit', (e) => {
        e.preventDefault(); // منع إعادة تحميل الصفحة

        const email = document.getElementById('email').value;
        const password = document.getElementById('password').value;

        // محاكاة تسجيل الدخول (Mock Login)
        if (email && password) {
            console.log("محاولة تسجيل الدخول:", email);
            
            // محاكاة تأخير بسيط للشبكة
            setTimeout(() => {
                // توجيه المستخدم إلى لوحة التحكم
                window.location.href = 'dashboard.html';
            }, 500);
        }
    });
});
