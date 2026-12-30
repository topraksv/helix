# Değişiklik Kaydı

Her sürümde neyin değiştiği, en yeni üstte. Sürüm numarası `app.json`
içindeki `expo.version`'dır; nasıl seçildiği geliştiricinin kendi sürüm
defterinde yazılıdır ve bu depoya dahil değildir.

Notlar kısa tutulur: ne değişti, tek cümle. Sebebi ve ölçümü commit'te.

## 2.3.0

### Minor Changes

- Uygulamanın işareti canlı: yaprakları hafifçe sallanıyor, dokununca ve eşitleme bitince karşılık veriyor. "Canlı zemin" kapalıyken duruyor.
- Fatura, abonelik, ileri tarihli işlem, kart ekstresi ve gelir her listede kendi simgesi ve adıyla görünüyor.
- Yaklaşan Takvimi'nde her ayın yanında ödenecek toplam, satırlarda günün adı ve ödeme yöntemi yazıyor.
- Mali Tablo'da bir hücre neyin beklendiğini söylüyor: "Bekleniyor · 15 Ocak". Boş kalemde "–" var.
- Mali Tablo'da bir kalemin sayfasından bir aya basınca o ayın yalnız o kaleme ait hareketleri açılıyor. Önceden ayın tamamı açılıyordu.
- Mali Tablo'daki düzenleme düğmesinin adı görünüme uyuyor: kalemler sütunsa "Kolonlar", satırsa "Satırlar", tek ayda "Kalemler".
- Kart Ekstresi'nde büyük rakam artık ödeyeceğin kalan tutar, ekstre toplamı altında. Harcamalarda yazdığın mağaza adı görünüyor.
- Durum'da "Bu Ay" kartının ilk satırı net değişimi, geliri ve çıkışı söylüyor.
- Bakiye farkına yol açmış olabilecek kayıtlar adı, hesabı ve tutarıyla listeleniyor.
- Döviz çevirici hangi kuru kullandığını ve kurun ne zamana ait olduğunu yazıyor.
- Belgelerdeki fotoğraf uygulamanın içinde tam ekran açılıyor. Dışarıda açmak için ayrı bir düğme var.
- Canlı Piyasalar'ın sayfasında bağlantı yokken üstte "Çevrimdışı" yazıyor.
- Ayarlar'daki "Bekleyen Kayıtlar" satırı kaç kayıt olduğunu söylüyor.
- Kaydeden ve gönderen büyük düğmeler iş sürerken halkaya dönüşüyor, bitince yeniden açılıyor.

### Patch Changes

- Telefonda tema ya da renk paleti değişince ekran takılmıyor: bastığın anda daire açılıyor, sayfa altında değişip yumuşakça geliyor.
- Ekleme ve düzenleme sayfalarının hepsi aynı bitiyor: boydan boya Kaydet, altında Vazgeç. Vazgeç yazdığını sormadan silmiyor.
- Açılıştaki çizim telefonda takılmadan akıyor.

## 2.2.0

### Minor Changes

- Uygulamanın işareti yeniden çizildi: simgesi, açılışı, girişteki ve ayarlardaki hâli yeni. Rengi her palette Amber. Açılışta sarmal çiziliyor, yaprakları açılıyor.
- Telefonda tema ya da renk paleti değişince yeni görünüm, bastığın kutudan daire gibi açılıyor.
- Açılan bir pencere kapanırken sönerek iniyor, arkadaki sayfa yerine yumuşakça geliyor. Önceden ikisi de bir anda değişiyordu.
- Tanıtım turunda adımlar yana kayarak geçiyor, pencere boy değiştirmiyor.
- Ayarlar seni adınla karşılıyor, adını "Hesap ve Güvenlik" altından değiştirebiliyorsun.
- Eşitleme kartı Ayarlar'da "Hesap ve Güvenlik" altında duruyor.

### Patch Changes

- Ayarlar'daki "Bekleyen Kayıtlar" satırı aynı adlı sayfayı açıyor. Önceden sayfanın adı başkaydı.
- Expo Go'da başka bir uygulamadan geçince ya da aynı uygulamaya yeniden girince arkadaki canlı zemin görünüyor. Önceden Expo Go tamamen kapatılana kadar düz renk kalıyordu.

## 2.1.0

### Minor Changes

- Ayarlar'da tema ve renk paleti, ekranın küçük resmini gösteren kutulardan seçiliyor. Paletler Amber, Petrol ve Adaçayı; Servi kullanıyorsan uygulama Adaçayı ile açılıyor.
- Ekranların arkasına yavaşça hareket eden bir zemin geliyor, kartlar cam gibi görünüyor. Ayarlar'da "Canlı zemin" hareketi durduruyor, "Saydamlığı azalt" kartları düz renkle çiziyor.
- Yazılar büyüyor ve cihazın kendi yazı tipiyle gösteriliyor.
- Yatırım hareketi, taksit planı, iade, ekstre satırı, boş kalem, kullanılmayan kişi ve ödeme yöntemi soru sorulmadan siliniyor. Altta 6 saniye duran "Geri Al" silineni geri getiriyor.
- Geri alınamayan işler için düğmeyi basılı tutman gerekiyor: hesap silme, veri sıfırlama, "Ürünü Tamamen Kaldır" ve "Aktar ve Sil".
- Hesap makinesi ve takvim ayrı bir pencerede değil, alanın altında açılıyor.
- Durum'da "Ay sonu tahmini" bakiyenin hemen altında duruyor.
- Ay Detayı önce ay sonundaki bakiyeyi, sonra gelir, gider ve neti gösteriyor. Kayıtlar türüne göre gruplanıyor.
- Mali Tablo'nun "Tek ay" görünümünde kalemler Giderler, Gelirler ve "Ay sonucu" başlıkları altında toplanıyor.
- Mali Tablo'nun üstündeki araçlar ve görünüm seçici telefonda tek satırda duruyor. Okuma rehberinin düğmesi "İşlem Ekle"nin karşısına geçti.
- Bir kalemin sayfasında kayıtlı ayların ortalaması ve her ay için bir çubuk var. Çubuğa basınca o ay açılıyor.
- Abonelikler'de aylık maliyet, yıllık toplam, sıradaki ödeme ve son fiyat değişikliği tek kartta. Daha önceki fiyat değişiklikleri de bu karttan açılıyor.
- Yaklaşan Takvimi günü başa yazıyor. Gelirler artı işaretiyle yeşil, ödemeler kırmızı görünüyor.
- Abonelik kartında sıradaki ödeme günleri yan yana bir şeritte duruyor.
- Geri yükleme eksiksiz bittiğinde pencere açılmıyor, altta kısa bir bildirim çıkıyor. Alınamayan satır varsa pencere yine açılıyor.
- Alttaki çubukta seçilen her simge kendi hareketini yapıyor. Seçili sekmenin arkasındaki yuvarlak sekmenin adına göre genişliyor.
- E-posta alanı "@" yazınca gmail.com, hotmail.com, outlook.com ve icloud.com'u öneriyor.
- Düğmelerin, başlıkların ve menü satırlarının yazısında kelimeler büyük harfle başlıyor ("Giriş Yap", "Geri Bildirim").
- Durum'daki yaklaşan ödeme satırında tutar tek başına duruyor. "Tahmini tutar" ve "Tutar belirtilmedi" adın altına yazılıyor. 390 pt'den dar telefonda düğme adın altına iniyor.
- Geri Bildirim'de bölüm adları başlık gibi büyük yazılıyor.

### Patch Changes

- Tutar alanına noktasıyla yazılan "1.234.567,89" olduğu gibi kalıyor. Önceden noktadan sonrası kuruş sayılıyor, alanda 1,23 kalıyordu.
- Tutar alanına yapıştırılan "45.90" 45,90 olarak okunuyor. Önceden 4.590 oluyordu.
- iPhone'da bir pencere açıkken uygulama değiştiriciye geçince ekran bulanık görünüyor. Önceden açık pencerenin arkasındaki tutarlar okunabiliyordu.
- Edge'de şifre alanında tek göz düğmesi var. Önceden tarayıcının kendi düğmesi de görünüyordu.
- Yaklaşan Takvimi'nde aynı güne düşen satırlar ada göre diziliyor. Önceden sıra aydan aya değişebiliyordu.
- Yatırım eklerken "Yeni Ürün Tanımla" ile tanımlanan ürün forma seçili geliyor. Önceden form eski üründe kalabiliyor, alım yanlış ürüne yazılabiliyordu.
- Yeni ürün tanımlandıktan sonra yazdıkların duran aynı forma dönülüyor. Önceden kaydedilmiş form altta açık kalıyor, aynı hareket ikinci kez kaydedilebiliyordu.
- Bir yatırım hareketini düzenlerken yeni ürün tanımlayınca düzenleme kaldığı yerden sürüyor. Önceden yeni bir hareketin formu açılıyordu.
- Düzenlenen yatırım hareketinin ürünü formda seçili geliyor. Önceden birden fazla ürün varken "Ürün" boş açılıyordu.
- Formu açıkken silinen bir yatırım hareketi için "Yatırım hareketi silindi" yazıyor ve form kapanıyor. Önceden form sessiz kalıyor ya da yanlış yere "Henüz yatırım ürünü yok" diyordu.
- Dokunulmamış bir yatırım formundan çıkarken "Kaydedilmemiş değişiklikler var" diye sorulmuyor.
- Geniş ekranda sayfalar yüklenirken dar açılıp sonra yana kaymıyor.
- Yatırım geçmişinde her satır hareketin adını yazıyor ("Alış", "Satış"). Önceden düğmenin adı yazıyordu ("Alış Ekle").

## 2.0.8

### Patch Changes

- Henüz gönderilmemiş bir değişikliğin, aynı kayda başka cihazdan gelen bir değişiklikle ekranda geçici olarak bile değişmiyor. Gönderilene kadar ekranda kalıyor.
- Sunucu bir eşitlemeyi yetki hatasıyla reddettiğinde uygulama önce oturumu yeniliyor, olmazsa yeniden giriş istiyor.
- Cihazdaki oturum başka bir hesaba aitse eşitleme boşuna yeniden denemiyor, doğrudan giriş istiyor.
- Sunucu oturumu kabul etmezse uygulama çevrimdışı açılmak yerine giriş ekranını açıyor.
- İnternet yokken şifre doğrulaması artık deneme sayılmıyor. Bağlantı gelince doğru şifre beklemeden kabul ediliyor.
- Şifre doğrulamasında giriş başka bir hesaba düşerse uygulama artık çevrimdışı sürmüyor. Oturum kapanıyor ve yeniden giriş isteniyor.
- Aynı hesap farklı saat dilimlerindeki iki cihazda kullanılırken, birinde bugünün tarihiyle girilen yatırım kaydı diğerinde eşitlemeyi artık gece yarısına kadar durdurmuyor.
- Hesap silinirken buluttaki belgeler silinemezse "yine de sil" seçeneği artık yok. Hesap silinmiyor ve işlem yeniden denenebiliyor.
- Adı değişen, erken kapatılmış bir kredi, tablo yeniden içe aktarılınca artık açık bir plan olarak geri gelmiyor, kapalı kalıyor.
- Tablo yeniden içe aktarılırken bir taksitli alımın adı ya da aylık tutarı değiştiyse, ya da aynı takvimli iki alımdan biri tablodan çıkarıldıysa, alım artık Taksitler'den kaybolmuyor.
- Tablodan aktarılan bir taksit gelir sütunundaysa artık aynı adlı gider kategorisine yazılıp eşitleniyor. Önce eşitlenemiyordu.
- Bir kategori silinip notları başka kategoriye taşınırken aynı aya ait iki notun ikisi de artık korunuyor.
- Yeni abonelikte kalem seçmeden Kaydet'e basınca alanın altında "Bir kalem seç." uyarısı çıkıyor. Ekran tepkisiz kalmıyor.
- Kurulumda yazılıp listeye eklenmemiş bir kişi ya da ödeme yöntemi, "Kaydet ve Kullanmaya Başla"da sessizce kaybolmuyor. Önce eklemen isteniyor.
- Telefonda Mali Tablo'da Ocak'tan önceki aya, Aralık'tan sonraki aya oklarla geçilebiliyor.
- Hatırlatıcılar arka planda yenilenirken kapatılırsa artık hemen iptal ediliyor. Yenileme bitince yeniden kurulmuyor.

## 2.0.7

### Patch Changes

- Uygulamanın iç düzeni ailedeki diğer uygulamalarla aynı yapıya getirildi; eşitleme, güvenlik ve veri testleri güçlendirildi. Kullanırken fark edilen bir değişiklik yok.

## 2.0.6

### Patch Changes

- Açılışta logo çizilirken görülen kısa takılma giderildi; ilk ekran artık çizim bittikten sonra hazırlanıyor.
- Expo SDK 58'in son düzeltme sürümleri kuruldu; web'de arkada kalan ekran artık dokunuş ve klavye odağı almıyor.
- Açılıştaki logo çizimi daha akıcı; basamakların uçlarında görünen ince çizgiler giderildi.

## 2.0.5

### Patch Changes

- Sunucunun kabul etmediği tek bir kayıt artık sonraki bütün gönderimleri durdurmuyor; yalnız o kayıt "Bekleyen Kayıtlar"a alınıyor, gerisi gidiyor.
- Bekleyen bir e-posta değişikliği sırasında şifre değişince geçersiz kalan kodların yerine yenileri kendiliğinden gönderiliyor.
- Uygulama yeniden açılınca ya da internet yokken, daha önce buluta gönderilmiş belgeler artık "gönderilmemiş" diye uyarılmıyor.
- Hesap silindikten sonra başka bir cihazın yüklediği belgeler de buluttan en geç bir gün içinde siliniyor.

## 2.0.4

### Patch Changes

- Bu cihazda başka bir hesabın gönderilmemiş kayıtları dururken yeni hesapla giriş yapılınca artık ne silineceği söylenip soruluyor; onaylanırsa giriş yapılıyor. Eskiden o hesap geri gelemiyorsa cihaz kilitli kalıyordu.
- Güncellemeden sonra, eski sürümün buluta gönderemeyip kenara aldığı kayıtlar bir kez kendiliğinden yeniden gönderiliyor; eskiden Ayarlar'dan tek tek denemek gerekiyordu.

## 2.0.3

### Patch Changes

- Şifre başka bir cihazdan değiştirilince ya da oturum sunucuda kapanınca buluta gitmemiş kayıtlar ve belgeler artık silinmiyor; aynı hesapla yeniden girince gönderiliyor.
- Bu cihazda bir hesabın gönderilmemiş kayıtları dururken başka bir hesapla giriş yapılamıyor; önce o hesabın eşitlenmesi isteniyor.
- Hesap dondurulamayınca çıkan uyarı, gönderilemeyen kayıtların Ayarlar'da nerede görüleceğini de söylüyor.

## 2.0.2

### Patch Changes

- Bir taksitte kimin harcaması olduğu ya da kategorisi değiştirilince ödenmiş taksitler de değişiyor; eskiden eski kişide kalıyordu.
- Canlı piyasa grafiğinin üstünde Satış / Alış seçeneği var; alış çizgisi kutudaki alış fiyatıyla çiziliyor.
- Dijital cüzdan (Tami gibi): ödeme yönteminde bakiyesi girilince cüzdandan ödenen faturalar tabloda ikinci kez gider sayılmıyor, yalnız listeleniyor; cüzdanda kalan para ve bu ay çekilecek tutar görünüyor, yetmeyecekse Durum'da uyarı çıkıyor.
- Çıkış yaparken buluta gidemeyen kayıtlar varsa önce soruluyor; eskiden sessizce siliniyordu.
- Gece 00:00–03:00 arasında bugünün tarihiyle girilen yatırım işlemi eşitlemeyi artık durdurmuyor.

## 2.0.1

### Patch Changes

- Değişken tutarlı otomatik ödemeli abonelik, vadesi gelince tahmini tutarıyla ödenmiş sayılıyor; tahmin yoksa bekliyor.
- Abonelik kaydedilince alttaki şerit sonraki ödeme tarihini gösteriyor; abonelik formu tek tarih ("Sonraki ödeme") gösterip ondan sonrakini küçük not olarak yazıyor.
- Bir kaydı düzenlemeye açınca sayfa forma kayıyor.
- Ana sayfadaki bakiye kartında ay sonu tahmininin altındaki çift çizgi teke indi.
- Mali Tablo'nun yıl yıl kolon düzeni yeni bir yıl seçiciyle düzenleniyor.
- Analiz ekranı grafikle açılıyor.
- İade ve döviz notları aynı yazı boyutunda; TRY'ye dokununca para birimi listesi doğrudan açılıyor; kur alınamayınca sade dille söyleniyor.
- Excel içe aktarma hücre yorumlarını kalemlere dağıtıyor, kalanını notta tutuyor.
- Çeyrek, yarım, tam ve Ata altın fiyatları kuyumcu fiyatlarına daha yakın hesaplanıyor.
- Yeni İşlem'de alanlar soru gibi soruluyor ("Ne tür bir harcama?", "Nasıl ödedin?").
- "Bakiye Düzeltme" artık "Bakiyemi Düzelt".
- Hesaplanan kolonda her işlem türünün altında örnek hesap var.
- Kartın kesim ve son ödeme günü listeden seçiliyor, altında örnekle açıklanıyor.
- Taksitte ödenen taksit sayısı yazılmıyor; ilk taksit ayından ya da alış tarihinden uygulama hesaplıyor.
- Hiç kayıt yokken ana sayfa ilk harcamanın nasıl ekleneceğini söylüyor.
- Kişiler eşin ya da çocuğun harcamaları örneğiyle açıklanıyor.

## 2.0.0

### Major Changes

- Uygulama Expo SDK 58'e geçti: telefonda Expo Go'yu güncellemen gerekiyor (App Store'da 58.0.5 ve sonrası); eski Expo Go uygulamayı açmıyor.

## 1.9.9

### Patch Changes

- Kaydedince alttaki şerit kaydı, tutarını ve bakiyenin öncesini/sonrasını gösteriyor; Geri Al ve Düzenle yanında.
- Ödeme Onayı ekranı Bekleyenler'e katıldı: beklenen ödemeler orada Ödendi, Tutarı Düzelt, Ertele ve Atla ile kapanıyor.
- Durum'daki yaklaşan ödeme tek dokunuşla ödendi sayılıyor ve geri alınabiliyor.
- Kaydet düğmeleri eksik alanda sönmüyor; dokununca eksik alan kırmızıyla gösteriliyor.
- ₺0'dan başlayıp ilk kayıtlarda eksiye düşen bakiye için bir kez gerçek bakiyeyi yazma önerisi çıkıyor. Yedekten geri yüklenen hesapta bu öneri çıkmıyor.
- Taksit her giderde seçilebiliyor; kartsız taksit kendi ödeme gününe yazılıyor.
- Kalem ve ödeme yöntemi formdan çıkmadan ekleniyor.
- Yatırım alışında serbest bakiye yetmezse Mali Tablo'dan para eklenebiliyor, satış tutarı Mali Tablo'ya aktarılabiliyor.
- Kategorisiz kayıtlar "Belirtilmedi" adıyla gösteriliyor; Mali Tablo görünüm adları sadeleşti, telefon "Tek ay" ile açılıyor.
- Giriş ekranında "Yeni hesap oluştur" üstte; kod e-postası için gereksiz klasörü hatırlatılıyor.
- Senkronize hesapta çıkış soru sormadan yapılıyor; gönderilmemiş kayıt varsa uyarıyor.
- Yatırım işlemine iki kez hızlı dokunmak kaydı iki kez yazmıyor; yatırıma para eklemek, adı ya da türü değiştirilmiş "Yatırım" kalemini ezmiyor.
- Taksit planı olan ödeme yöntemi silinirken plan ekstre günleri eksik bir karta taşınamıyor.
- Mali Tablo'da bir kayıttan sonra tablo baştan kurulmuyor; yalnız rakamı değişen hücreler yeniden çiziliyor.
- Açılış logosu yalnız ilk açılışta ve bir kez çiziliyor; webde giriş ekranına yönlenirken ikinci kez çizilmiyor, Expo Go'da da görünüyor.
- İç düzen: Ödendi onayı, hesap silme, işlem satırı ayrıntısı ve yatırım ekranlarının veri okuması tek yerde; açılış bakımı adım adım ayrıldı.

## 1.9.8

### Patch Changes

- Nokta tuşlu klavyede yazılan nokta ondalık ayırıcı sayılıyor; "45.9" artık 459 TL olmuyor.
- Deneme süresi biten yıllık aboneliğin ilk ödeme tarihi doğru hesaplanıyor.
- Silinmiş bir yatırım ürünü yeniden kaydedilemiyor.
- Birkaç ekranda kayıttan sonra eşitleme başlamıyordu; artık başlıyor.
- Web'de piyasa verisi doğrudan alınamayınca yedek yoldan da geliyor.
- Yatırım cüzdanına giren transfer gelir gibi yeşil değil, nötr renkte gösteriliyor.
- Ekran okuyucu web'deki diyalogların adını okuyor; onay kutularının durumunu söylüyor.
- Boş gövdeli bir geri bildirim isteği sunucu hatası vermiyor.
- Hesap makinesi, işlem yazılırken sonucu önizliyor.
- Hatırlatma günü ve bekleyenleri gösterme ayarı diğer cihazlara hemen eşitleniyor.
- E-posta bağlantısı internet yokken açılırsa harcanmıyor; internet gelince sayfa yenilenebiliyor.
- Excel aktarımında bir yılın sayfasında bakiye sayılan sütun, aynı adı taşıyan diğer yıllarda artık dışarıda kalmıyor; maaşlar eksik aktarılmıyor.
- Yeni "Telefon" kategorisi yatırım ikonu değil, iletişim ikonu alıyor.
- Kayıt onayı ve şifre yenileme e-postayla gelen 6 haneli kodla yapılıyor; kod, e-postanın okunduğu cihazdan bağımsız olarak uygulamaya girilebiliyor.
- E-posta adresi değişikliği bağlantıyla değil, eski ve yeni adrese gelen iki kodla onaylanıyor; kodlardan biri yanlışsa doğru girilen tekrar istenmiyor.
- Hesap ve Güvenlik'te şifre yenileme ayrı sayfaya gitmeden, kart içinde kod ve yeni şifreyle yapılıyor.
- Açılışta logo bir kez çiziliyor; önce hazır hâliyle, sonra baştan çizilerek iki kez görünmüyor.
- Küçük logo yayınlayan 62 marka (Akbank, Netflix, Türk Telekom ve diğerleri) artık pikselli değil, keskin görünüyor.

## 1.9.7

### Patch Changes

- Giriş yapmadan da geri bildirim gönderebiliyorsun; yanıt yazdığın e-postaya geliyor.
- Bir cihazda silinip geri alınan kayıt, eşitlemede reddedilip takılı kalmıyor; başka cihazın sildiği bir kaydı da geri getirmiyor.
- Android'de klavye açılınca sekme çubuğu gizleniyor; iki renk çifti daha okunur.

## 1.9.6

### Patch Changes

- Güncellemeden sonraki ilk eşitlemeden önce yapılan bir düzenleme, başka bir cihazın doldurduğu yeni alanları (örneğin bir iadenin bağlı olduğu işlem) boşaltmıyor.
- Güncellemeyle yeni alan kazanan kayıtlar sunucudan yeniden alınıyor; eski cihazdaki boş hâlleri kalmıyor.
- Aynı anda yazılmış çok sayıda kayıtta eşitleme takılıp kalmıyor.

## 1.9.5

### Patch Changes

- Bir taksit planında yalnızca başlığı değiştirmek, ekstre içe aktarımının bilerek dışarıda bıraktığı geçmiş taksitleri artık geri getirmiyor.
- Döngü günleri boş bırakılan bir kartla alınan yedek geri yüklenebiliyor; o kart senkronu da durdurmuyor.
- Tarihi değiştirilen döviz işlemi yeni günün kuruyla hesaplanıyor.
- Tamamen ödenmiş bir ekstre, kur yükselince kısmi ödenmişe dönmüyor.
- Yedekten geri yükleme önce diğer cihazlardaki değişiklikleri alıyor; onları yedekteki hâline döndürmüyor.
- Taksit iadesi ve plan silme Geri Al ile geri alınabiliyor.
- Veri sıfırlamada kayıtlar sayılamazsa ekran "silinecek kayıt yok" demiyor, yeniden denemeyi öneriyor.
- Ekran okuyucu, satırlardaki Düzenle, Sil ve Ödendi düğmelerini kaydın adıyla okuyor.
- Yatırımlar ekranı bir kayıttan sonra bir anlığına yanıp sönmüyor; Mali Tablo ayar değişikliğinde tüm hücreleri yeniden çizmiyor.
- E-posta değişikliği bağlantısını bir e-posta tarayıcısı açınca değişiklik onaylanmıyor.
- Geri bildirim sınırı aynı anda gönderilen isteklerde aşılamıyor.

## 1.9.4

### Patch Changes

- İşaret yalnızca uygulama açılırken kendini çiziyor; giriş ekranında ve Özet'te sabit duruyor.
- Açılış ekranı seçili temanın zemininde açılıyor; amber koyuda artık soğuk bir siyah görünmüyor.
- Yeni bir cihazda girişten sonraki "Verilerin getiriliyor" beklemesi kısaldı: tablolar tek tek değil aynı anda isteniyor ve ayarlar önce yazılıyor.
- Çıkış ve hesap silme daha çabuk bitiyor.

## 1.9.3

### Patch Changes

- Açılışta Helix'in işareti kendini çiziyor ve uygulama hazır olunca yavaşça çekiliyor; arada boş bir ekran ya da yükleme çubuğu görünmüyor. "Hareketi azalt" açıksa işaret sabit ve bekletmiyor.
- "Önceki giriş" artık az önce yapılan girişi göstermiyor: uygulama açılırken aynı açılış iki kez sayılıyordu.
- Kayıt ya da onay e-postası gönderilemediğinde hata artık şifre yenilemeden söz etmiyor; ne yapılacağını söylüyor.

## 1.9.2

### Patch Changes

- Yeni Helix işareti: yaprakları ve yerleşimi her boyutta aynı, favicon'da da okunaklı.
- İşaret açılırken kendini çiziyor: sarmal iniyor, basamaklar geçiyor, yapraklar açılıyor. "Hareketi azalt" açıksa sabit.
- Web uygulaması ana ekrana kendi simgesiyle ekleniyor. Bağlantı kartı da e-postalar da yeni işareti taşıyor.

## 1.9.1

### Patch Changes

- Sekmelerin başlık alanı artık hep aynı yükseklikte; sekme değiştirince başlık ve altındaki içerik yerinden oynamıyor.
- Onay bağlantısı artık Helix'e gelip Supabase'e soruluyor; giriş ekranı adresin onaylandığını yalnız gerçekten onaylandıysa söylüyor.
- Oturum açıkken açılan bir onay bağlantısının mesajı, sonraki bir çıkışta giriş ekranında belirmiyor.

## 1.9.0

### Minor Changes

- Yeni hesaplar e-posta onayıyla açılıyor; onay e-postası şifre yenileme e-postasıyla aynı görünümde.
- Onay bağlantısının süresi dolduysa ya da e-posta gelmediyse giriş ekranından yeni bağlantı istenebiliyor.
- Onay bağlantısı başka bir tarayıcıda açıldığında giriş ekranı adresin onaylandığını, bağlantı geçersizse bunu söylüyor.

### Patch Changes

- "Helix başka bir sekmede açık" ekranı koyu temada okunmuyordu; artık her temada okunuyor ve ne yapılacağını iki adımda söylüyor.
- Web uygulaması daha hızlı açılıyor: yalnız geliştirmede kullanılan bir araç paketten çıkarıldı.

## 1.8.5

### Patch Changes

- Dövizli taksit planı geçmiş aylara bugünün kurunu yazıyordu; artık her taksit kendi günündeki kurla hesaplanıyor.
- Ödenmiş taksitlerden sonra kalan aylara yetmeyen bir toplam artık reddediliyor; eskiden tüm tutarı baştan bölüp fazla borç yazıyordu.
- Yıllık aboneliğin maliyeti artık tam tutarı gösteriyor: ₺1.199'luk plan ₺1.199,04 okunmuyor.
- Çıkış yapınca ya da hesabı silince cihazdaki belge dosyaları da siliniyor; silinen bir işlemin fişleri de geri alma süresi geçince kaldırılıyor.
- Yedek dosyası boş tabloları yazmıyor, böylece eski sürüm de açabiliyor; tablo önizlemesi tekrarlanan satırı içe aktarmanın saydığı gibi sayıyor.
- Mali Tablo'da bu ayın kapanışı artık Özet'teki "Ay sonu tahmini" ile aynı: ödenmemiş abonelik ve gelirler kendi kategorilerinde planlanan tutar olarak görünüyor.
- Otomatik ödemenin işlediği satırlar ay listelerinde "Otomatik ödendi" diye ayrılıyor.
- Çıkış yaparken buluta gitmemiş belgeler önce gönderiliyor; gönderilemeyen varsa çıkmadan önce soruluyor.
- Hesap silinirken belgeler buluttan silinemezse, silmeye devam etmeden önce soruluyor.

## 1.8.4

### Patch Changes

- Satır ya da sütuna verdiğin renk yedeği bozuyordu: o dosya geri yüklenmiyor, buluta da gönderilemiyordu. Hücre, sütun ve satır işaretlerinin üçü de artık sorunsuz gidip geliyor.
- Ekstre incelemesi, yatırım kurulumu, ürün ve işlem formları ile kart ödeme paneli, kaydedilmemiş bir şey varken geri çıkarken artık soruyor.
- Analiz tablosunda hareketi olmayan ay boş kalıyor; Mali Tablo'daki gibi ₺0,00 yazmıyor.
- Takvim günü, para birimi seçimi, özet ekranındaki piyasa kartı ve veritabanı kurtarma düğmesi artık imleç üzerine gelince de yanıt veriyor.
- İçe aktarma sihirbazında kartların arasındaki boşluk iki katına çıkmıyor.

## 1.8.3

### Patch Changes

- Listeler yüklenirken boş sayfa yerine gelecek içeriğin şekli duruyor; sayfa artık veriyle birlikte zıplamıyor.
- Bir satır silindiğinde liste boşluğu kapatıyor, aniden yukarı atlamıyor (telefonda).
- Listeye sonradan eklenen satır artık gecikmeli belirmiyor; sıralı giriş yalnız liste ilk açıldığında çalışıyor.
- Hata bildiren her uyarı artık aynı titreşimi veriyor; bazı hatalar sessiz kalmıyordu.
- Hareketi azalt açıkken sekmeler arası geçiş de duruyor; tek kaçak oydu.
- Hangi ekranın ne sıklıkla açıldığı, kişisel hiçbir veri taşımadan kendi projene sayılıyor.

## 1.8.2

### Patch Changes

- Akbank ekstresi artık okunuyor; harfleri PDF'in içinde olmayan bankaların dosyaları da satır satır çıkıyor.
- Ekstredeki taksit satırı sistemdeki kartla eşleşiyor ve "9/9" gibi son taksitler tanınıyor, tek çekim sayılmıyor.
- Ekstrede bir abonelik ödemesi görülünce bekleyen ödeme kapanıyor; aynı ödeme iki kez sayılmıyor.
- Aynı planı elle ikinci kez eklerken, aynı ayları aynı taksitle ödeyen bir plan varsa uyarı çıkıyor.
- Kartın kesim ya da vade günü değişince bekleyen harcamalar ve kart taksitleri yeni döngüye taşınıyor.
- Excel'e aktarımda hücreler ekrandaki gibi: iade tutarı düşüyor, yalnız takip ettiğin birinin harcaması sayılmıyor.
- Excel'e aktarılan kart taksit planları, dosyayı geri yüklediğinde yeniden plan olarak geliyor.
- Excel'i ikinci kez aktarmak, kendi yazdığın açılış bakiyesi beyanını artık silmiyor.
- Native uygulamada sekmeler arası geçiş yarıda kesilmiyor.

## 1.8.1

### Patch Changes

- Bir formdan yazdıklarını kaydetmeden "Değişiklikleri sil" ile çıkınca geri tuşu artık ekranın kendi bölümüne dönüyor; önceden Taksitler'de geri tuşu Mali Tablo yerine Durum'u açıyordu.

## 1.8.0

### Minor Changes

- Kart ekstresi ekranı: Durum'daki kart satırı ekstreyi açıyor; harcamaları, ödemeleri ve kalan borcu gösteriyor.
- Ekstreye tam, asgari ya da kısmi ödeme kaydedilebiliyor. Tam ödemede harcamalar ödediğin güne taşınıyor; kısmi ödemede bakiyenden yalnız ödediğin tutar düşüyor, kalanı "Karta kalan borç" olarak görünüyor.
- Hesaptan kart borcu gideri girerken aynı paranın iki kez düşeceği söyleniyor ve ekstre ödemesine yönlendiriyor.
- Kredi erken kapatılabiliyor ve kapatma her zaman geri alınabiliyor; kredi yeniden yapılandırılabiliyor ve kendi ödeme günü verilebiliyor.
- Harcamaya bağlı iade: harcamanın ekranında "İade Ekle" var; bağlı iadeler ve kalan tutar orada görünüyor.
- Bir ayın başlangıç bakiyesi belirtilebiliyor; o ay, öncesine sonradan eklenen kayıtlardan etkilenmeden bu bakiyeyle açılıyor.
- Kart harcaması yalnız ay seçilerek girilebiliyor; o ayın ekstresine ekleniyor.
- Taksite iade girilebiliyor: iade kalan taksitlere bölünerek ya da tek seferde düşüyor.
- Taksitler'de o ayın taksitleri kategorilere göre grafikle görünüyor.
- Taksit planı toplam tutarla da aylık taksitle de girilebiliyor; düzenlerken ödenen taksit sayısı değiştirilebiliyor.
- Excel'e aktarılan Abonelikler ve Yatırımlar sayfaları düzenlenip geri içe aktarılabiliyor: eşleşen kayıt güncelleniyor, yenisi ekleniyor, hiçbir şey silinmiyor.

### Patch Changes

- Face ID kilidi açılınca uygulama kaldığı ekrana dönüyor; önceden Taksitler'den Mali Tablo'ya geri gelinemiyor, uygulamayı kapatıp açmak gerekiyordu.
- Yeni kart taksidi ilk ekstresinden başlıyor; önceden bazı taksitler bu ayın geçmiş son ödeme gününe düşüp bakiyeyi hemen eksiye çekiyordu.
- Taksit kuruş farkı, bankaların çoğu gibi ilk taksitte; ödenmiş taksidi olan planı düzenlemek toplamı bozmuyor.
- Dövizli taksitlerin gelecek ayları güncel kurla hesaplanıyor; dövizli alışverişin iadesi kendi para biriminde giriliyor.
- Excel'in kolon kalanı satırları grafiklerde ve bütçelerde sayılmıyor, Analiz'de ayrı kartta görünüyor.
- Geçmişe uzanan içe aktarma, kurulumda yazdığın ay başı bakiyesini koruyor.
- Toplu girişteki ay toplamları Excel'deki gibi ayın 1'ine yazılıyor.
- İleri tarihli ama ödendi işaretli satırlar tabloda planlanan olarak görünüyor; önceden hiçbir yerde sayılmıyordu.
- Ödeme yöntemi değişince tarihsiz kart harcamaları yeni kartın ekstresine taşınıyor.
- Durum'daki kart satırından açılan ekrandan geri dönünce Mali Tablo sekmesi bozulmuyor.
- Şifre sıfırlama bağlantısı, Helix başka bir sekmede açıkken de açılıyor ve o sekmenin oturumuna dokunmuyor.
- Excel'den ya da ekstreden gelen bir planı düzenlerken tutar alanı artık boş gelmiyor.
- Excel'i yeniden aktarmak, içe aktarılmış bir alışverişe elle girdiğin iadeyi silmiyor.
- Geri bildirim maili yeni, okunaklı bir tasarımla geliyor.
- Excel'deki ay başı formülü ay ay değişse de Mali Tablo her geçmiş ayı dosyadaki ay başıyla açıyor.
- Uygulamada kapatılan kredi, Excel yeniden içe aktarılınca kapalı kalıyor ve kapatma yine geri alınabiliyor.
- Kurulumda içe aktarmadan sonra değiştirilen ay başı bakiyesi artık kaybolmuyor.
- Yazı tipi sıkıştırılmış ya da birden çok gömülü yazı tipi kullanan PDF ekstreler okunabiliyor.
- Bozuk ya da kasıtlı hazırlanmış bir PDF, ekstre okunurken uygulamayı artık dondurmuyor; okunamayan dosya adıyla bildiriliyor.
- Bildirim detaylarını kapatmak artık bildirimleri de kapatmıyor.
- iPhone'da sekme değiştirince Mali Tablo'nun bazen boş açılması düzeltildi; telefonda sekmeler şimdilik geçiş efekti olmadan değişiyor.

## 1.7.4

### Patch Changes

- Şifre yenileme, e-posta doğrulama ve geri bildirim mailleri tek bir Gmail hesabından gidiyor; önceden şifre mailleri yalnızca proje ekibindeki adreslere ulaşıyordu.
- Şifre yenileme maili Türkçe ve yeni tasarımıyla geliyor; bağlantı 5 dakika geçerli.
- Aydınlatma Metni, e-postaları gönderen servis olarak Resend yerine Google'ı (Gmail) listeliyor.

## 1.7.3

### Patch Changes

- Şifre yenileme bağlantısı, mail hangi tarayıcıda açılırsa açılsın şifre yenileme ekranını açıyor; önceden isteği yapan tarayıcı dışında giriş ekranı açılıyordu.
- Bağlantı saniyeler içinde "süresi dolmuş" demiyor: sayfayı açmak onu harcamıyor, yalnızca yeni şifreyi kaydettiğinde kullanılıyor.
- Eski şifreni yeniden seçince "şifre çok zayıf" yerine "yeni şifren eskisiyle aynı olamaz" yazıyor.
- Süresi dolmuş ya da kullanılmış bir bağlantıda kaydet'e basınca, yeni bağlantı isteyebileceğin ekran açılıyor.
- Şifre yenileme maili için Türkçe, yeni tasarımlı bir şablon hazırlandı.

## 1.7.2

### Patch Changes

- İçe aktarma, bu ayın taksitlerini artık sıfırlamıyor. Tablonun henüz doldurmadığı bir hücre "sıfır" sayılıyordu; Eylül'ün taksitleri iptal oluyor, Ekim ve Kasım'ınkiler görünüyordu.
- İlk kurulumdan sonra yapılan içe aktarma, bakiyeyi dosyanın ilk ayından kuruyor; önceden kurulumda yazdığın bakiye korunuyor ve dosyanın geçmişiyle uyuşmuyordu.
- Aynı dosyayı ikinci kez aktarmak bakiye düzeltmelerini koruyor; önceden ikinci aktarım onları siliyordu.
- Taksit kartında üstteki satır her zaman bulunduğun ayı gösteriyor; yanındaki sayaç ise barla birlikte, baktığın aya göre değişiyor.
- Bakiye kolonları diğer kolonlar gibi kalemle düzenleniyor. "Mali Tablo'da göster" yalnızca Ay Başı satırının altında.
- Mali Tablo'yu sona kaydırınca sağda boşluk kalmıyor; hiçbir kolon da bunun için genişletilmiyor.
- Geçmiş ay girişinde tutar alanları geniş ekranda daha geniş, tek sayıda kolon olduğunda son alan kendi sütununda kalıyor.
- Analizdeki tablo bulunduğun aya odaklı açılıyor; o ay pencerede yoksa son aya.
- Sıfırlama ekranında "tümünü seç" var.
- "Bu cihazda kalan kayıtlar", tablonun adının yanına kaydın kendisini de yazıyor.
- İlk kurulumda kredi kartı ekstre ve son ödeme günü opsiyonel; girilmezse taksit kendi ayına düşüyor.
- İçe aktarma bittiğinde kaç taksit planı kurulduğu yazıyor.

## 1.7.1

### Patch Changes

- Excel içe aktarımı, hangi kolonun gelir hangisinin gider olduğunu tablonun kendi bakiye formülünden okuyor; başlıktaki kelimeden değil.
- Bir hücre kendi değerinden fazlasını yazmıyor. Yorumunda taksit listesi olan hücre iki kez sayılıyordu: 23.672,13'lük ev kredisi tabloya 46.000 olarak düşüyordu.
- Aynı taksit iki ayrı isimle yazıldığında tek plan oluyor. Plan artık adıyla değil, takvimiyle tanınıyor.
- Excel'den kurulan taksit planları yalnızca tablonun yazmadığı aylara satır yazıyor.
- Ay başı bakiyesi, aktarılan en erken aya yazılıyor. O ay için rakam yoksa sıfırdan başlıyor.
- Tablo kendi bakiyesini elle yeniden başlattığı yerde uygulama da yeniden başlıyor; aradaki fark bir düzeltme satırı oluyor.

## 1.7.0

### Minor Changes

- Kredi kartı ekstresindeki taksitler Taksitler ekranına düşüyor: "3/9" diyen bir satır artık tek bir harcama değil, arkasındaki planın kendisi.
- Bir ekstre yalnız kendi ayına yazıyor. Ekran dönemi ve kartı soruyor; her satır o dönemin ödeme gününe düşüyor, alışveriş tarihi ayrıca saklanıyor.
- Ekstre satırı kendi kalemine oturuyor; hiçbiri tutmazsa kalemsiz kalıyor ve ekran bunu söylüyor.
- Mali Tablo'nun iki bakiye kolonunu yeniden adlandırabiliyor, ay başı kolonunu kapatabiliyorsun.
- Excel'de açılış bakiyesinin hangi kolondan okunacağını sen seçiyorsun; liste her kolonu vereceği rakamla gösteriyor.
- Excel'deki taksitler kolon başlığına bakılmadan okunuyor.
- Canlı piyasa kartındaki "Alış" gerçek tezgâha yaklaştı: satış fiyatından ölçülmüş bir makas düşülüyor — altın %1,25, dolar %0,22, euro %0,42.

### Patch Changes

- Veri sıfırlama, biten bir silmeye "hiçbir şey silinmedi" demiyor.
- Sıfırlama, planı silinmiş taksit satırlarını da alıyor; önceden her şeyi silen bir sıfırlamadan sonra bile bakiye kalıyordu.
- Mali Tablo, hiç kayıt olmayan yılları geri okuyla açmıyor.
- Taksitler ekranında ay okları yalnızca taksitin olduğu aylar arasında geziniyor.
- Mali Tablo hücresindeki kayıt satırı işyeri adıyla başlıyor.
- Abonelik maliyeti, aylık ve yıllık rakamı piyasa kartındaki düzenle veriyor.
- Sıfırlama ekranı, yatırım kapsamının cüzdanın açılış nakdini de sıfırladığını söylüyor.
- Boş yatırım grafiğinin yanındaki gereksiz açıklama kaldırıldı.

### Internal

- Bakım geçişi, onaylanamayan tek bir bekleyen ödeme yüzünden bütünüyle durmuyor.
- `matchStatementCategory`, `statementPlanSpec`, `parseBalanceColumns` ve kuyumcu makası için testler eklendi.

## 1.6.0

### Minor Changes

- Canlı piyasa verisi, cihazın fiyat kaynağına ulaşamadığı ağlarda da geliyor: istek önce doğrudan, olmazsa Supabase üzerinden yapılıyor.
- Piyasa detay ekranı beslemenin durumunu söylüyor — fiyat son bilinen değerse bunu, grafik çizilemiyorsa sebebini yazıyor.

### Internal

- Canlı Piyasalar ekranına altı e2e testi geldi; bu ekranın hiç tarayıcı kapsamı yoktu.
- `supabase/functions/market-proxy` sıkı bir izin listesiyle yazıldı: URL'i çağıran seçmiyor.

### Patch Changes

- Excel çıktısındaki varlık türleri uygulamanın kendi adlarını kullanıyor: "Kıymetli Maden", "Borsa", "BES".

## 1.5.0

### Minor Changes

- CSV çıktısı yerini Excel çıktısına bıraktı. Mali tablon her yıl kendi sayfasında iniyor; düzenleyip aynı sihirbazdan geri yükleyebiliyorsun.
- İçe aktarma sihirbazına şablon indirme geldi: bir yıllık boş bütçe tablosu, örnek rakamlarla.
- İçe aktarma artık yalnız Excel kabul ediyor.

### Patch Changes

- Durum ve Yatırımlar'daki ana tutar her girişte yerleşmiş rakamın hemen altından canlanıyor; Taksitler'deki aylık tutar da sayıyor.
- Mali Tablo'da içinde bulunulan ay her iki görünümde aynı şekilde boyanıyor; renk işareti taşıyan hücre de ayını gösteriyor.
- Abonelik satırında imleç vurgusu kartın kenarına yapışmıyor.
- İzlenen bir aboneliğin kimin olduğu "Sonraki" ile aynı şeritte yazıyor.
- Canlı piyasa detayında dönem değişimi, aralık ve kapanış tek blokta.
- Ödeme Yöntemleri formunda marka işareti ismin hizasında duruyor.
- Marka logoları tek boyutta çiziliyor; 16 piksellik logo yayımlayan kurumlar için daha iyi bir kaynak yok.

### Internal

- Marka işareti denetimi yenilendi.
- CSV'nin formül enjeksiyonu koruması `domain`'e taşındı ve tersine çevrilebilir yapıldı.
- Dışa aktarmaya satır tavanı eklendi.
- `.claude/rules/export-import-contract.md`: yeni bir alanın dışa aktarma yüzeyine de inmesini şart koşan kural.

## 1.4.3

### Patch Changes

- Site verisine izin vermeyen tarayıcılarda (Safari gizli mod, "tüm çerezleri engelle") giriş yapılamıyordu.
- Cihaz, çalışma alanının hangi hesaba ait olduğunu kaydedemediğinde giriş sürdürülmüyor; sebebi söyleyerek reddediyor.
- Hesap değiştirildiğinde tabloda sabitlenen satır ve kolon artık hesapla birlikte siliniyor.
- Tarayıcı belge deposunu kapattığında ekler sayfa yenilenene kadar kayıp görünüyordu.
- Klavyeyle kaydırılabilen alanlar tab durağı almıyordu.

### Internal

- Yönlendirme ve hedef-boyut e2e denetimleri artık gerçekten ölçüyor.
- `src/kit/services/kv.ts` mutation taban kaydı eklendi; `release.yml` `gh release create`'in kendi hatasına bakıyor.

## 1.4.2

### Patch Changes

- Aydınlatma Metni'ne uygulamanın gerçekten istek attığı alıcılar eklendi: TCMB, exchangerate-api, Binance ve marka logosu için Google / DuckDuckGo / icon.horse.
- Geri bildirim satırı, e-posta adresinin de gönderildiğini söylüyor.
- "Hesap açmadan kullanabilirsiniz" cümlesi kaldırıldı — Helix hesapsız kullanılamıyor.
- 180 günlük hata kaydı süresini eşitlemenin tetiklediği yazıldı.
- Aydınlatma Metni ekranı klavyeyle kaydırılabiliyor.
- CHANGELOG ve README'deki iki kırık bağlantı kaldırıldı.

### Internal

- `DataGateScreen`: 20 ekranın tekrar ettiği yükleniyor çerçevesi tek bileşende.
- Lint ratchet (`lint-baseline.json`) ve gecelik "yayındaki sürüm" karşılaştırması.
- Tag'lerden otomatik GitHub Release.

## 1.4.1

### Patch Changes

- "Bu ay net değişim" ve benzeri satırların vurgusu çizgiye kadar uzanıyor.
- Hesap içinden şifre yenilendiğinde bağlantının hangi adrese gittiği yazıyor.
- Açık temada "Helix başka bir sekmede açık" ekranındaki durum yazısı okunur hale geldi.
- Şifre yenilendikten sonra çıkan "Expo Go'da Aç" düğmesi kaldırıldı.
- Piyasa detayında satış fiyatı üstte, alış altında; grafiğin altında aralığın en düşük ve en yüksek değeri ile değişim lira ve yüzde olarak yazıyor.

## 1.4.0

### Minor Changes

- Satır vurguları kartın kenarına kadar uzanıyor (özet, yaklaşanlar, ayarlar, hesap güvenliği, kurulum).
- Aydınlatma Metni onayı tek satıra indi: aynı yerde açılır, onaylanır, tekrar açılır.
- Giriş ekranındaki boşluklar tek ritme oturdu.
- Geri bildirimde yazı ya da ekran görüntüsü varken çıkılırsa uyarı veriliyor.
- Geri bildirimdeki Aydınlatma Metni bağlantısı gönderim notunun içine taşındı.
- Analizdeki sütun grafiğinde seçili sütun vurgulanıyor; vurgu ters yönde çalışıyordu.
- Pasta grafiğinde kilitlenen dilim koyu temada da görünüyor.
- Yatırım dağılımı telefonda da halka grafiği.
- Piyasa detayındaki grafik ekran açıkken kendini tazeliyor.
- Geri bildirim gönderimi hesap başına saatlik sınıra bağlandı.
- Tanıtım turu yalnızca hesap ilk kez oluşturulduğunda çıkıyor.
- Analizdeki pasta grafiği telefon genişliklerinde her zaman üstte, kategoriler altında.
- Giriş ekranındaki bağlantılar alt alta ve tek boyutta.
- Hesap oluşturma notu ülke adı yerine olan biteni söylüyor.
- Aydınlatma Metni onayı, onaylandığında görünür şekilde değişiyor.

## 1.3.0

### Minor Changes

- Kaydettikten hemen sonra "Düzenle"ye basınca az önce kaydedilen satır açılıyor.
- Okunamayan tutar "limit aşıldı" yerine okunamadığını söylüyor.
- Yapıştırılan `₺-5` eksi kalıyor; iade aynı büyüklükte harcamaya dönüşmüyor.
- Taksit önizlemesi kurulacak planla aynı rakamı gösteriyor.
- Yatırım işleminde hatalı tarih, tarih hatası olarak bildiriliyor.
- Eşitleme ve ekstre içe aktarma belirgin şekilde hızlandı.

## 1.2.0

### Minor Changes

- Uygulama telefonda yeniden açılıyor: Helix, Expo SDK 57'ye taşındı.
- App Store'daki Expo Go bir süredir eski sürümü çalıştıramıyordu; mobil taraf fiilen kapalıydı.
- Tarayıcıdaki görünüm ve davranış aynı kaldı.
- Önceki mobil güncelleme soyu kapandı; telefon yeni güncellemeyi bir kez indirir.

## 1.1.0

### Minor Changes

- İşlemlere eklenen fiş ve faturalar tüm cihazlarda açılıyor.
- Uygulamaya aydınlatma metni eklendi, Ayarlar'dan okunabiliyor.
- Eşitleme belirgin şekilde hızlandı.
- İkinci sekmede açılınca çıkan ekran ne olduğunu anlatıyor ve diğer sekme kapanınca kendiliğinden açılıyor.
- Yayın öncesi 32–36 numaralı veritabanı göçleri uygulanmalıdır.

## 1.0.0

### Major Changes

- 2026-09-02'ye kadar yapılmış her şey.
- Bu tarihe kadar uygulama `main`'den sürekli yayımlandı ve sürüm numarası taşımadı; o dönemin doğru kaydı commit geçmişinin kendisidir.
