package app.taxi.income;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TaxiPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
