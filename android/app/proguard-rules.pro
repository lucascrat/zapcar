# Regras do R8 (otimização + ofuscação do build release).
# O Capacitor e os plugins já trazem as regras deles (consumer rules).

# Ponte window.Android (MainActivity.WebAppInterface): o JavaScript chama os
# métodos pelo nome, então nome e anotação não podem mudar.
-keepattributes JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class br.com.client.chegoja.MainActivity$WebAppInterface { *; }

# Plugins Capacitor são carregados pelo nome escrito em capacitor.plugins.json.
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.plugins.** { *; }
-keep class com.getcapacitor.community.** { *; }
-keep class com.equimaps.capacitor_background_geolocation.** { *; }

# Anotações e genéricos usados pelos plugins e pelo Firebase.
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Mantém a linha do erro nos relatórios de falha do Play Console
# (com o mapping.txt), sem expor o nome do arquivo original.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
