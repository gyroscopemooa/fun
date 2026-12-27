package net.manytool.app;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.animation.AlphaAnimation;
import android.view.animation.Animation;
import android.view.animation.AnimationSet;
import android.view.animation.TranslateAnimation;
import android.widget.*;
import java.util.*;

/** Native credit checkout. Prices are always read from Google Play, never hard-coded locally. */
public final class PlayCreditsPanel extends LinearLayout implements PlayCreditBilling.Listener, AutoCloseable {
    private static final int INK=Color.rgb(25,31,43), MUTED=Color.rgb(108,119,137), SURFACE=Color.WHITE,
        CANVAS=Color.rgb(247,248,250), PRIMARY=Color.rgb(18,137,160), SELECTED=Color.rgb(230,247,249);
    private final TextView balance, payButton, status, summaryCredits, summaryPrice;
    private final LinearLayout packs;
    private final PlayCreditBilling controller;
    private final boolean english;
    private PlayCreditBilling.Offer selected;
    private int previewCredits;
    private int previewQuantity=1;
    private final List<PlayCreditBilling.Offer> availableOffers=new ArrayList<>();
    private final Map<Integer,TextSwitcher> previewQuantityLabels=new HashMap<>();
    private final Map<Integer,TextView> previewMinusButtons=new HashMap<>();
    private static final int[] PREVIEW_CREDITS={1,5,10,100};

    public PlayCreditsPanel(Activity activity, PlayCreditBilling.Backend backend, Runnable close, boolean english) {
        super(activity); setOrientation(VERTICAL); setBackgroundColor(CANVAS); setPadding(dp(24),dp(32),dp(24),dp(26));
        this.english=english;
        LinearLayout header=new LinearLayout(activity); header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title=text(t("크레딧 충전","Credit top up"),26,INK,true); title.setGravity(Gravity.CENTER_VERTICAL); header.addView(title,new LinearLayout.LayoutParams(0,dp(64),1));
        TextView closeButton=text("×",28,MUTED,false); closeButton.setGravity(Gravity.CENTER); closeButton.setBackground(round(Color.rgb(236,240,244),22)); closeButton.setOnClickListener(v->close.run()); header.addView(closeButton,square(44));
        LinearLayout body=new LinearLayout(activity); body.setOrientation(VERTICAL);
        body.addView(header,lp(-1,64,0,0,0,20));

        LinearLayout wallet=card(); wallet.addView(text(t("보유 크레딧","Your credits"),13,MUTED,false));
        balance=text(t("잔액을 확인하고 있어요","Checking your balance"),20,INK,true); wallet.addView(balance,lp(-1,-2,8,0,0,0)); body.addView(wallet,lp(-1,-2,0,0,0,24));
        body.addView(text(t("충전 상품","Top-up products"),19,INK,true),lp(-1,-2,0,0,0,12));
        packs=new LinearLayout(activity); packs.setOrientation(VERTICAL); body.addView(packs);
        loadingRow();
        LinearLayout summary=card();
        summary.addView(text(t("결제 예정","Order summary"),13,MUTED,false));
        LinearLayout summaryLine=new LinearLayout(activity); summaryLine.setGravity(Gravity.CENTER_VERTICAL);
        summaryCredits=text(t("상품을 선택해 주세요","Select a package"),18,INK,true); summaryLine.addView(summaryCredits,new LinearLayout.LayoutParams(0,-2,1));
        summaryPrice=text(t("Google Play 가격","Google Play price"),16,INK,true); summaryLine.addView(summaryPrice); summary.addView(summaryLine,lp(-1,-2,8,0,0,0));
        body.addView(summary,lp(-1,-2,18,0,0,0));
        controller=new PlayCreditBilling(activity,backend,this);

        // Only the list scrolls; the status line and pay button stay on screen.
        ScrollView scroll=new ScrollView(activity); scroll.addView(body,new ScrollView.LayoutParams(-1,-2)); addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        status=text(t("Google Play 가격을 불러오는 중","Loading Google Play prices"),13,MUTED,false); status.setGravity(Gravity.CENTER); addView(status,lp(-1,-2,10,0,0,12));
        payButton=text(t("상품을 선택해 주세요","Select a package"),17,Color.WHITE,true); payButton.setGravity(Gravity.CENTER); payButton.setEnabled(false); payButton.setAlpha(.45f); payButton.setBackground(round(PRIMARY,12)); payButton.setOnClickListener(v->{if(selected!=null)controller.buy(selected.productId);}); addView(payButton,lp(-1,60,0,0,0,0));
        controller.connect();
    }

    private void loadingRow() { packs.removeAllViews(); TextView loading=text(t("Google Play 상품을 불러오는 중","Loading Google Play products"),15,MUTED,false); loading.setGravity(Gravity.CENTER_VERTICAL); loading.setPadding(dp(20),0,dp(20),0); loading.setBackground(round(SURFACE,18)); packs.addView(loading,lp(-1,64,0,0,0,0)); }
    private LinearLayout pack(PlayCreditBilling.Offer offer) {
        LinearLayout row=new LinearLayout(getContext()); row.setGravity(Gravity.CENTER_VERTICAL); row.setPadding(dp(20),0,dp(16),0); row.setTag(offer); row.setClickable(true);
        row.addView(text(offer.credits+t(" 크레딧"," credits"),16,INK,true),new LinearLayout.LayoutParams(0,-2,1));
        row.addView(text(offer.formattedPrice,15,INK,true),lp(-2,-2,0,12,0,0));
        row.setOnClickListener(v->{selected=offer;refreshSelection();});
        return row;
    }
    private void refreshSelection() {
        for(int i=0;i<packs.getChildCount();i++) { LinearLayout row=(LinearLayout)packs.getChildAt(i); boolean active=row.getTag()==selected; row.setBackground(stroke(active?SELECTED:SURFACE,active?PRIMARY:Color.rgb(229,233,238),12,active?2:1)); }
        payButton.setEnabled(selected!=null); payButton.setAlpha(selected==null ? .45f : 1f);
        if(selected!=null) { summaryCredits.setText(selected.credits+t(" 크레딧"," credits")); summaryPrice.setText(selected.formattedPrice); payButton.setText(t("선택한 상품 결제","Pay selected product")); }
    }
    private void previewRows() {
        packs.removeAllViews(); selected=null;
        previewQuantityLabels.clear(); previewMinusButtons.clear();
        TextView notice=text(t("충전 화면 미리보기 · 실제 가격은 Google Play에서 표시됩니다","Preview only · Google Play shows the local price"),13,MUTED,false); notice.setPadding(dp(2),0,0,dp(10)); packs.addView(notice);
        for(int credits:PREVIEW_CREDITS) packs.addView(previewPack(credits),lp(-1,60,0,0,0,10));
        previewCredits=1; previewQuantity=1; refreshPreview(); payButton.setText(t("Google Play 결제 준비 중","Google Play billing unavailable"));
    }
    private LinearLayout previewPack(int credits) {
        LinearLayout row=new LinearLayout(getContext()); row.setGravity(Gravity.CENTER_VERTICAL); row.setPadding(dp(20),0,dp(16),0); row.setTag(credits); row.setClickable(true);
        LinearLayout copy=new LinearLayout(getContext()); copy.setOrientation(VERTICAL);
        copy.addView(text(credits+t(" 크레딧"," credits"),16,INK,true));
        copy.addView(text(t("Google Play 가격","Google Play price"),12,MUTED,false));
        row.addView(copy,new LinearLayout.LayoutParams(0,-2,1));
        LinearLayout counter=new LinearLayout(getContext()); counter.setGravity(Gravity.CENTER_VERTICAL);
        counter.setPadding(dp(4),dp(4),dp(4),dp(4)); counter.setBackground(round(Color.rgb(38,38,38),16));
        TextView minus=stepperButton("−",credits+t(" 크레딧 수량 줄이기"," credits decrease quantity"));
        counter.addView(minus,square(40)); previewMinusButtons.put(credits,minus);
        TextSwitcher quantity=new TextSwitcher(getContext());
        quantity.setFactory(()->{ TextView number=text("",20,Color.WHITE,true); number.setGravity(Gravity.CENTER); return number; });
        quantity.setCurrentText("0"); quantity.setTag(0);
        counter.addView(quantity,new LinearLayout.LayoutParams(dp(48),dp(32))); previewQuantityLabels.put(credits,quantity);
        TextView plus=stepperButton("+",credits+t(" 크레딧 수량 늘리기"," credits increase quantity"));
        counter.addView(plus,square(40)); row.addView(counter);
        row.setOnClickListener(v->{previewCredits=credits;previewQuantity=1;refreshPreview();});
        minus.setOnClickListener(v->{
            if(previewCredits!=credits || previewQuantity==1) { stepperNudge(v,-1); return; }
            previewQuantity--; refreshPreview();
        });
        plus.setOnClickListener(v->{
            if(previewCredits!=credits) { previewCredits=credits; previewQuantity=1; }
            else if(previewQuantity<Integer.MAX_VALUE/credits) previewQuantity++;
            else { stepperNudge(v,1); return; }
            refreshPreview();
        });
        return row;
    }
    private TextView stepperButton(String symbol,String description) {
        TextView button=text(symbol,20,Color.WHITE,true); button.setGravity(Gravity.CENTER);
        button.setBackground(round(Color.rgb(58,58,58),20)); button.setContentDescription(description); button.setFocusable(true);
        return button;
    }
    private void stepperNudge(View view,int direction) {
        if(!android.animation.ValueAnimator.areAnimatorsEnabled()) return;
        view.animate().translationX(dp(4)*direction).setDuration(70)
            .withEndAction(()->view.animate().translationX(0).setDuration(130).start()).start();
    }
    private Animation numberRoll(float from,float to,float opacityFrom,float opacityTo) {
        AnimationSet animation=new AnimationSet(true);
        animation.addAnimation(new TranslateAnimation(Animation.RELATIVE_TO_SELF,0f,Animation.RELATIVE_TO_SELF,0f,Animation.RELATIVE_TO_SELF,from,Animation.RELATIVE_TO_SELF,to));
        animation.addAnimation(new AlphaAnimation(opacityFrom,opacityTo));
        animation.setDuration(220);
        return animation;
    }
    private void refreshPreview() {
        summaryCredits.setText((previewCredits*previewQuantity)+t(" 크레딧"," credits")); summaryPrice.setText(t("Google Play 가격","Google Play price")+" × "+previewQuantity);
        for(Map.Entry<Integer,TextSwitcher> entry:previewQuantityLabels.entrySet()) {
            int credits=entry.getKey(), next=credits==previewCredits?previewQuantity:0;
            TextSwitcher number=entry.getValue();
            int current=(Integer)number.getTag();
            if(current!=next) {
                int direction=next>current?1:-1;
                if(android.animation.ValueAnimator.areAnimatorsEnabled()) {
                    number.setInAnimation(numberRoll(direction,0,0,1));
                    number.setOutAnimation(numberRoll(0,-direction,1,0));
                    number.setText(String.valueOf(next));
                } else number.setCurrentText(String.valueOf(next));
                number.setTag(next);
            }
            previewMinusButtons.get(credits).setAlpha(next<=1?.45f:1f);
        }
        for(int i=0;i<packs.getChildCount();i++) { View row=packs.getChildAt(i); Object tag=row.getTag(); if(tag instanceof Integer) row.setBackground(stroke(((Integer)tag)==previewCredits?SELECTED:SURFACE,((Integer)tag)==previewCredits?PRIMARY:Color.rgb(229,233,238),12,((Integer)tag)==previewCredits?2:1)); }
    }
    private LinearLayout card() { LinearLayout view=new LinearLayout(getContext()); view.setOrientation(VERTICAL); view.setPadding(dp(20),dp(19),dp(20),dp(19)); view.setBackground(round(SURFACE,20)); return view; }
    private String t(String ko,String en) { return english ? en : ko; }
    private TextView text(String value,int size,int color,boolean bold) { TextView view=new TextView(getContext()); view.setText(value); view.setTextSize(size); view.setTextColor(color); if(bold)view.setTypeface(Typeface.DEFAULT,Typeface.BOLD); return view; }
    private int dp(int value) { return (int)(value*getResources().getDisplayMetrics().density+.5f); }
    private LinearLayout.LayoutParams lp(int width,int height,int top,int left,int right,int bottom) { LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(width,height>0?dp(height):height); p.setMargins(dp(left),dp(top),dp(right),dp(bottom)); return p; }
    private LinearLayout.LayoutParams square(int size) { return new LinearLayout.LayoutParams(dp(size),dp(size)); }
    private GradientDrawable round(int color,int radius) { GradientDrawable shape=new GradientDrawable(); shape.setColor(color); shape.setCornerRadius(dp(radius)); return shape; }
    private GradientDrawable stroke(int color,int line,int radius,int width) { GradientDrawable shape=round(color,radius); shape.setStroke(dp(width),line); return shape; }
    @Override public void status(String message){status.setText(message);}
    @Override public void products(List<PlayCreditBilling.Offer> offers) {
        packs.removeAllViews(); selected=null;
        payButton.setEnabled(false); payButton.setAlpha(.45f);
        List<PlayCreditBilling.Offer> ordered=new ArrayList<>(offers); ordered.sort(Comparator.comparingInt(o->o.credits)); availableOffers.clear(); availableOffers.addAll(ordered);
        if(ordered.isEmpty()) {
            if(AppFeatures.SHOW_CREDIT_PREVIEW) { previewRows(); status.setText(t("충전 화면 미리보기","Top-up preview")); }
            else { loadingRow(); payButton.setText("구매 가능한 상품이 없습니다"); }
            return;
        }
        for(PlayCreditBilling.Offer offer:ordered) packs.addView(pack(offer),lp(-1,64,0,0,0,10));
        selected=ordered.get(0); refreshSelection();
    }
    @Override public void balance(long value) { balance.setText(value+t(" 크레딧"," credits")); }
    @Override public void verified(PlayCreditBilling.Receipt receipt){balance(receipt.balance);}
    public void resume(){controller.restore();}
    @Override public void close(){controller.close();}
}
