package id.daop6.ppjkai;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import com.getcapacitor.BridgeActivity;

/**
 * Blocks the app until everything background GPS tracking needs is on, re-checked every time the
 * app comes back to the front (the user may switch something off while it is open).
 */
public class MainActivity extends BridgeActivity {
    private AlertDialog gate;

    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Back would finish the activity, destroying the WebView and with it GPS tracking and uploads.
        // Send the app to the background instead, like Home.
        getOnBackPressedDispatcher().addCallback(this, new androidx.activity.OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() { moveTaskToBack(true); }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        if (gate != null) gate.dismiss();
        gate = null;
        check();
    }

    private void check() {
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (!granted(Manifest.permission.ACCESS_FINE_LOCATION)) {
            show("Izin lokasi", "Aplikasi butuh izin lokasi untuk mencatat rute inspeksi. Pilih \"Saat aplikasi digunakan\" dan \"Lokasi akurat\".",
                () -> ask(Manifest.permission.ACCESS_FINE_LOCATION));
        } else if (lm != null && !lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            show("Nyalakan GPS", "GPS (Lokasi) HP sedang mati. Nyalakan agar rute inspeksi tercatat.",
                () -> open(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)));
        } else if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
            // Without it the "tracking aktif" notification of the GPS service is hidden.
            show("Izin notifikasi", "Izinkan notifikasi agar tanda \"Tracking inspeksi PPJ aktif\" tampil selama inspeksi.",
                () -> ask(Manifest.permission.POST_NOTIFICATIONS));
        } else if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
            // Battery optimisation (aggressive on Xiaomi/Oppo/Vivo) stops GPS with the screen off.
            show("Optimasi baterai", "Pilih \"Izinkan\" agar Android tidak menghentikan tracking saat layar mati.",
                this::askBatteryExemption);
        } else if (pm != null && pm.isPowerSaveMode()) {
            // Battery saver turns GPS off with the screen off on many phones.
            show("Matikan hemat baterai", "Mode hemat baterai menghentikan GPS saat layar mati. Matikan selama inspeksi.",
                () -> open(new Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS)));
        }
        // ponytail: vendor autostart / "Tanpa batasan" screens differ per brand and can't be detected; see README.
    }

    private void show(String title, String message, Runnable fix) {
        gate = new AlertDialog.Builder(this).setTitle(title).setMessage(message).setCancelable(false)
            .setPositiveButton("Buka pengaturan", null).create();
        gate.show();
        // Keep the dialog up after the click; onResume re-checks once the user is back.
        gate.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> fix.run());
    }

    private boolean granted(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    // After a denial with "jangan tanya lagi" Android no longer shows the prompt, so open the app's settings instead.
    private void ask(String permission) {
        SharedPreferences prefs = getSharedPreferences("gate", MODE_PRIVATE);
        if (prefs.getBoolean(permission, false) && !shouldShowRequestPermissionRationale(permission)) {
            open(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
        } else {
            prefs.edit().putBoolean(permission, true).apply();
            requestPermissions(new String[] { permission }, 1);
        }
    }

    @SuppressLint("BatteryLife")
    private void askBatteryExemption() {
        if (!open(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())))) {
            open(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
    }

    private boolean open(Intent intent) {
        try { startActivity(intent); return true; } catch (Exception e) { return false; } // screen missing on some ROMs
    }
}
