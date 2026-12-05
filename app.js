// app.js
// يحتوي على منطق لوحة التحكم (التنقل بين الأقسام، الخريطة، بيانات الموظفين الوهمية)

document.addEventListener('DOMContentLoaded', () => {
    // 1. منطق التنقل بين الأقسام (Tabs)
    const navItems = document.querySelectorAll('.nav-item');
    const tabPanes = document.querySelectorAll('.tab-pane');

    navItems.forEach(item => {
        item.addEventListener('click', () => {
            // إزالة الكلاس نشط من جميع الأزرار
            navItems.forEach(nav => nav.classList.remove('active'));
            // إضافة الكلاس نشط للزر الحالي
            item.classList.add('active');

            // إخفاء جميع الأقسام
            tabPanes.forEach(pane => pane.classList.remove('active'));
            
            // إظهار القسم المطلوب
            const targetId = item.getAttribute('data-target');
            const targetPane = document.getElementById(targetId);
            if (targetPane) {
                targetPane.classList.add('active');
            }

            // تحديث الخريطة إذا تم فتح قسم النطاق الجغرافي (لمنع خطأ ظهور الخريطة رمادية)
            if (targetId === 'geofence' && typeof map !== 'undefined') {
                setTimeout(() => {
                    map.invalidateSize();
                }, 100);
            }
        });
    });

    // عرض التاريخ الحالي
    const dateOptions = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
    document.getElementById('currentDate').innerText = new Date().toLocaleDateString('ar-EG', dateOptions);

    // تسجيل الخروج
    document.getElementById('logoutBtn').addEventListener('click', () => {
        window.location.href = 'index.html';
    });


    // 2. منطق إدارة الموظفين (Mock Data)
    let employees = [
        { id: 'EMP001', name: 'أحمد محمود', email: 'ahmed@example.com', deviceId: 'device_abc123' },
        { id: 'EMP002', name: 'سارة خالد', email: 'sara@example.com', deviceId: null },
        { id: 'EMP003', name: 'محمد علي', email: 'mohamed@example.com', deviceId: 'device_xyz789' }
    ];

    const employeesTableBody = document.querySelector('#employeesTable tbody');

    function renderEmployees() {
        employeesTableBody.innerHTML = '';
        employees.forEach((emp, index) => {
            const tr = document.createElement('tr');
            
            // حالة الجهاز: إذا كان هناك deviceId يعني أن الموظف سجل الدخول بهاتفه
            const deviceStatus = emp.deviceId 
                ? '<span style="color: #4ade80;">مقترن بجهاز</span>' 
                : '<span style="color: var(--text-muted);">غير مقترن</span>';
            
            // زر إعادة التعيين يظهر فقط إذا كان مقترناً
            const actionBtn = emp.deviceId
                ? `<button class="btn-danger reset-device-btn" data-index="${index}">إعادة تعيين الجهاز</button>`
                : '-';

            tr.innerHTML = `
                <td>${emp.id}</td>
                <td>${emp.name}</td>
                <td>${emp.email}</td>
                <td>${deviceStatus}</td>
                <td>${actionBtn}</td>
            `;
            employeesTableBody.appendChild(tr);
        });

        // إضافة حدث لزر إعادة التعيين
        document.querySelectorAll('.reset-device-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const index = e.target.getAttribute('data-index');
                // محاكاة مسح deviceId من قاعدة البيانات
                employees[index].deviceId = null;
                alert(`تم إعادة تعيين جهاز الموظف: ${employees[index].name}`);
                renderEmployees(); // إعادة رسم الجدول
            });
        });
    }

    // إضافة موظف جديد
    const addEmployeeForm = document.getElementById('addEmployeeForm');
    addEmployeeForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const newEmp = {
            id: document.getElementById('empCode').value,
            name: document.getElementById('empName').value,
            email: document.getElementById('empEmail').value,
            deviceId: null // عند الإضافة يكون غير مقترن
        };
        employees.push(newEmp);
        alert('تم إضافة الموظف بنجاح (بيانات وهمية حالياً)');
        addEmployeeForm.reset();
        renderEmployees();
    });

    // رسم الجدول لأول مرة
    renderEmployees();


    // 3. منطق تقارير الحضور (Mock Data)
    const reports = [
        { date: '2023-10-25', name: 'أحمد محمود', in: '08:00 AM', out: '04:05 PM', gps: 'صحيح', biometric: 'مقبول' },
        { date: '2023-10-25', name: 'محمد علي', in: '08:15 AM', out: '04:00 PM', gps: 'صحيح', biometric: 'مقبول' },
        { date: '2023-10-25', name: 'سارة خالد', in: 'غائب', out: 'غائب', gps: '-', biometric: '-' }
    ];

    const reportsTableBody = document.querySelector('#reportsTable tbody');
    reports.forEach(rep => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${rep.date}</td>
            <td>${rep.name}</td>
            <td style="color: ${rep.in === 'غائب' ? '#ff4d4d' : 'inherit'}">${rep.in}</td>
            <td>${rep.out}</td>
            <td>${rep.gps}</td>
            <td>${rep.biometric}</td>
        `;
        reportsTableBody.appendChild(tr);
    });


    // 4. منطق الخريطة (Leaflet.js) للنطاق الجغرافي
    // إحداثيات افتراضية (مثلاً الرياض)
    let mapCenter = [24.7136, 46.6753]; 
    let map = L.map('map').setView(mapCenter, 13);

    // إضافة طبقة الخريطة (OpenStreetMap)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors'
    }).addTo(map);

    let marker;
    let circle;
    let currentRadius = 100;

    // دالة لتحديث أو رسم الدبوس والدائرة
    function updateGeofence(latlng, radius) {
        if (marker) {
            map.removeLayer(marker);
        }
        if (circle) {
            map.removeLayer(circle);
        }

        marker = L.marker(latlng).addTo(map);
        circle = L.circle(latlng, {
            color: '#4cd7f6',
            fillColor: '#4cd7f6',
            fillOpacity: 0.2,
            radius: radius
        }).addTo(map);
    }

    // رسم مبدئي
    updateGeofence(mapCenter, currentRadius);

    // عند النقر على الخريطة، تغيير الموقع
    map.on('click', function(e) {
        mapCenter = [e.latlng.lat, e.latlng.lng];
        updateGeofence(mapCenter, currentRadius);
    });

    // تغيير نصف القطر عبر شريط التمرير
    const radiusInput = document.getElementById('radiusInput');
    const radiusValueDisplay = document.getElementById('radiusValue');
    
    radiusInput.addEventListener('input', (e) => {
        currentRadius = parseInt(e.target.value);
        radiusValueDisplay.innerText = currentRadius;
        updateGeofence(mapCenter, currentRadius);
    });

    // حفظ النطاق الجغرافي
    document.getElementById('saveGeofenceBtn').addEventListener('click', () => {
        const lat = mapCenter[0].toFixed(5);
        const lng = mapCenter[1].toFixed(5);
        alert(`تم حفظ النطاق الجغرافي بنجاح! \nالإحداثيات: ${lat}, ${lng} \nنصف القطر: ${currentRadius} متر`);
        // هنا سيتم إرسال البيانات إلى Firebase لاحقاً
    });

});
